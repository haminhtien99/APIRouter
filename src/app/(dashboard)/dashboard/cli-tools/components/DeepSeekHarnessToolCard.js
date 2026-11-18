"use client";

import { useEffect, useState } from "react";
import { Button, Card } from "@/shared/components";

const ENDPOINT = "/api/cli-tools/deepseek-harness-settings";

export default function DeepSeekHarnessToolCard({ baseUrl }) {
  const [status, setStatus] = useState(null);
  const [endpoint, setEndpoint] = useState(`${baseUrl}/v1`);
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(ENDPOINT, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not read the dsh profile");
        setStatus(data);
      } catch (error) {
        if (!controller.signal.aborted) setFeedback({ error: error.message });
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    load();
    return () => controller.abort();
  }, []);

  async function sync() {
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch(ENDPOINT, status.baseUrl ? { method: "PUT" } : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: endpoint }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not sync the dsh profile");
      setStatus(data);
      setFeedback({ message: `Synced ${data.modelCount} models and ${data.subagentModelCount} subagent routes. Reload dsh to use the updated catalog.` });
    } catch (error) {
      setFeedback({ error: error.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card padding="sm" className="space-y-4">
      <div className="space-y-1">
        <h3 className="font-medium">DeepSeek Harness (dsh)</h3>
        {status && <p className="break-all text-xs text-text-muted">{status.configPath}</p>}
      </div>
      {status?.baseUrl && <p className="text-sm">Endpoint <code>{status.baseUrl}</code></p>}
      {status?.installed && status.hasAPIRouter && (
        <p className="text-sm text-text-muted">{status.modelCount} models · {status.subagentModelCount} subagent routes</p>
      )}
      {status?.installed && !status.baseUrl && (
        <label className="flex flex-col gap-1 text-sm">
          APIRouter endpoint
          <input value={endpoint} onChange={(event) => setEndpoint(event.target.value)}
            className="rounded border border-border bg-surface px-2 py-1" />
          <span className="text-xs text-text-muted">Set the APIRouter key in dsh or provide <code>APIROUTER_API_KEY</code> to the launcher.</span>
        </label>
      )}
      {status && !status.installed && <p className="text-sm text-text-muted">Launch the dsh web profile once to initialize it on this machine.</p>}
      {status?.installed && (
        <Button size="sm" onClick={sync} loading={busy} disabled={busy || (!status.baseUrl && !endpoint.trim())}>
          Sync models and subagents
        </Button>
      )}
      {feedback && <p role="status" className={feedback.error ? "text-sm text-red-600" : "text-sm text-green-600"}>{feedback.error || feedback.message}</p>}
    </Card>
  );
}
