import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("announces a load failure and recovers through a named button", async () => {
  const fetchRecord = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ label: "Synthetic test record" }));
  vi.stubGlobal("fetch", fetchRecord);
  render(<App />);

  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Principle local demo",
  );
  expect(screen.getByRole("status").textContent).toBe("Loading sample record…");
  await screen.findByText("Sample record unavailable.");
  const button = screen.getByRole("button", { name: "Reload sample record" });
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  await screen.findByText("Synthetic test record");
  expect(screen.getByRole("status").textContent).toBe("Synthetic test record");
  expect(document.activeElement).toBe(button);
});
