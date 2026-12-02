import { useEffect, useState } from "react";
import { loadRecords, type AppRecord } from "./records";
import styles from "./App.module.css";

type RecordState =
  | { status: "loading" | "error" }
  | { status: "loaded"; records: AppRecord[] };

export function App() {
  const [state, setState] = useState<RecordState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void loadRecords(controller.signal)
      .then((records) => {
        if (!controller.signal.aborted) setState({ status: "loaded", records });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });
    return () => controller.abort();
  }, []);

  return (
    <main className={styles.page}>
      <h1>Principle</h1>
      <h2 id="records-heading">Synthetic records</h2>
      {state.status === "loading" && <p role="status">Loading records…</p>}
      {state.status === "error" && <p role="alert">Records are unavailable.</p>}
      {state.status === "loaded" && (
        <ul aria-labelledby="records-heading">
          {state.records.map((record) => (
            <li key={record.id}>{record.name}</li>
          ))}
        </ul>
      )}
    </main>
  );
}
