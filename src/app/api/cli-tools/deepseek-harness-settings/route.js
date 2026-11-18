import { buildModelsList } from "@/app/api/v1/models/route";
import { getHarnessStatus, syncHarnessModels } from "@/lib/deepSeekHarnessConfig";

let pendingSync = Promise.resolve();

function fallbackProfile(request) {
  return (request && new URL(request.url).searchParams.get("profile")) || "web";
}

function validProfile(profile) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(profile);
}

export async function GET(request) {
  const profile = fallbackProfile(request);
  if (!validProfile(profile)) return Response.json({ error: "Invalid DeepSeek Harness profile" }, { status: 400 });
  try {
    return Response.json(await getHarnessStatus(profile));
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}

function queueSync(request, baseUrl) {
  const result = pendingSync.then(() => sync(request, baseUrl));
  pendingSync = result.catch(() => {});
  return result;
}

async function sync(request, baseUrl) {
  const profile = fallbackProfile(request);
  if (!validProfile(profile)) return Response.json({ error: "Invalid DeepSeek Harness profile" }, { status: 400 });
  try {
    const status = await getHarnessStatus(profile);
    if (!status.installed) return Response.json({ error: `DeepSeek Harness profile "${profile}" is not initialized on this machine` }, { status: 404 });
    if (!status.baseUrl && !baseUrl) return Response.json({ error: "Configure the APIRouter endpoint for this profile first" }, { status: 400 });
    const models = await buildModelsList(["llm"], { activeOnly: true });
    const result = await syncHarnessModels(profile, models, { baseUrl });
    return Response.json({ ...result, success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}

export async function PUT(request) {
  return queueSync(request);
}

export async function POST(request) {
  let baseUrl;
  try {
    const body = await request.json();
    const url = new URL(body.baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("Invalid endpoint");
    }
    url.pathname = url.pathname.replace(/\/+$/, "");
    if (!url.pathname.endsWith("/v1")) url.pathname += "/v1";
    baseUrl = url.href;
  } catch {
    return Response.json({ error: "A valid HTTP(S) APIRouter base URL is required" }, { status: 400 });
  }
  return queueSync(request, baseUrl);
}
