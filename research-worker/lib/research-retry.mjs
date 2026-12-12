// Classify platform failures, never job descriptions or an agent's final prose.
export function isRetryableResearchFailure(error) {
  if (!error || typeof error !== "object") return false;
  if (error.details?.turnStatus && error.details.turnStatus !== "failed") return false;
  const info = error.codexErrorInfo ?? error.details?.codexErrorInfo;
  const infoName = typeof info === "string" ? info : info && typeof info === "object" ? Object.keys(info).join(" ") : "";
  const code = String(error.code || "");
  const message = String(error.message || error.error || "");
  const issue = `${code} ${infoName} ${message}`.replace(/[_-]/gu, " ");
  if (/sign[ -]?in|unauthori[sz]ed|authentication|permission|usage.?limit|quota|credits?|billing|invalid.?model|model.?not.?found|ledger|runtime.?missing|prompt.?invalid|operation.?conflict/iu.test(issue)) return false;
  if (error.retryableResearch === true || error.details?.retryableResearch === true) return true;
  if ([408, 429, 500, 502, 503, 504].includes(Number(error.httpStatusCode ?? error.status)) && !/^CHATGPT_DESKTOP_/u.test(code)) return true;
  if (/model.{0,80}(?:at capacity|overloaded|busy|temporarily unavailable)|(?:server|service).{0,80}(?:at capacity|overloaded|temporarily unavailable)|too many requests|rate.?limit|server.?overloaded|internal.?server.?error|http.?connection.?failed|stream.?connection.?failed|response.?stream.?disconnected/iu.test(issue)) return true;
  return /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|CHATGPT_DESKTOP_UNAVAILABLE|CHATGPT_DESKTOP_BUILDER_UNAVAILABLE|CHATGPT_DESKTOP_PROTOCOL_TIMEOUT)$/u.test(code);
}
