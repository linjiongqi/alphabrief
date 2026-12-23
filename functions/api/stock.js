import { fetchStockBundle, jsonResponse } from "./_shared.js";

export async function onRequestOptions() {
  return jsonResponse({ ok: true }, 204);
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") || "";
  const fault = url.searchParams.get("fault") || "none";
  const result = await fetchStockBundle(code, env, fault);
  return jsonResponse(result, result.ok ? 200 : 200);
}
