import { useEffect, useState } from "react";
import styles from "./App.module.css";

type RecordState =
  | { status: "loading" | "error" }
  | { status: "ready"; label: string };

export function App() {
  const [record, setRecord] = useState<RecordState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function loadRecord() {
      try {
        const response = await fetch("/api/records/sample-return", {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Record request failed");
        const { label } = await response.json();
        if (!controller.signal.aborted) setRecord({ status: "ready", label });
      } catch {
        if (!controller.signal.aborted) setRecord({ status: "error" });
      }
    }
    void loadRecord();
    return () => controller.abort();
  }, [attempt]);

  return (
    <main className={styles.content}>
      <h1>Principle local demo</h1>
      <h2>Sample record</h2>
      <div role="status">
        {record.status === "loading" && <p>Loading sample record…</p>}
        {record.status === "ready" && <p>{record.label}</p>}
        {record.status === "error" && <p>Sample record unavailable.</p>}
      </div>
      {attempt > 0 || record.status === "error" ? (
        <button
          type="button"
          onClick={() => {
            setRecord({ status: "loading" });
            setAttempt((previous) => previous + 1);
          }}
        >
          Reload sample record
        </button>
      ) : null}
    </main>
  );
}
