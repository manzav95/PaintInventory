import { useEffect, useState } from "react";
import config from "../config";
import { authHeaders } from "../utils/authToken";

export async function finishingRequest(path = "", body, { method } = {}) {
  const m = method ?? (body ? "PUT" : "GET");
  const response = await fetch(config.API_URL + "/api/finishing" + path, {
    method: m,
    headers: authHeaders(body ? { "Content-Type": "application/json" } : {}),
    cache: "no-store",
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw Error(data?.error || "Finishing schedule unavailable.");
  return data;
}

export function useSampleAlert(account, active) {
  const [codes, setCodes] = useState([]);
  useEffect(() => {
    setCodes([]);
    if (!account || !active) return;
    let cancelled = false;
    async function check() {
      try {
        const data = await finishingRequest("?alerts=1");
        if (!cancelled) setCodes(data.codes);
      } catch {
        if (!cancelled) setCodes([]);
      }
    }
    check();
    const timer = setInterval(check, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [account, active]);
  return codes;
}
