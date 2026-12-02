export type AppRecord = { id: number; name: string };

export async function loadRecords(signal: AbortSignal): Promise<AppRecord[]> {
  const response = await fetch("/api/records", { signal });
  if (!response.ok) throw new Error("Record request failed");
  return response.json();
}
