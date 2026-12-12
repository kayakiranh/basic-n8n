"use strict";
Object.assign(APIFlow, (() => {
  const {record, own, sensitive, sensitivePath, isJson, parse, read, MISSING} = APIFlow;
  const limits = {import: 5 * 1024 * 1024, response: 768 * 1024, execution: 8 * 1024 * 1024, request: 512 * 1024, nodes: 80};
  const encoder = new TextEncoder();
  const redacted = "[REDACTED]";
  function createRedactor(credentials = {}) {
    const secrets = new Set();
    let matcher;
    let dirty = true;
    let totalSecretSize = 0;
    let maskPayload = false;
    function remember(value) {
      if (maskPayload || value == null) return;
      if (typeof value === "object") {
        for (const item of Object.values(value)) remember(item);
        return;
      }
      const text = String(value);
      if (!text || secrets.has(text)) return;
      totalSecretSize += text.length;
      if (totalSecretSize > 100000 || secrets.size >= 1200) {
        secrets.clear();
        maskPayload = true;
        return;
      }
      secrets.add(text);
      dirty = true;
    }
    function discover(value) {
      if (!value || typeof value !== "object") return;
      for (const [key, item] of Object.entries(value)) {
        if (sensitive(key)) remember(item);
        else discover(item);
      }
    }
    Object.values(credentials).forEach(remember);
    function redactString(text) {
      if (maskPayload) return redacted;
      if (dirty) {
        const variants = [...secrets].flatMap(value => {
        const form = new URLSearchParams({v: value}).toString().slice(2);
        let encoded = form;
        try { encoded = encodeURIComponent(value); } catch { /* Invalid UTF-16 is already encoded by URLSearchParams. */ }
        return [value, encoded, form, JSON.stringify(value).slice(1, -1)];
      }).filter(Boolean).sort((a, b) => b.length - a.length);
        const escaped = variants.map(value => value.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&"));
        matcher = escaped.length ? new RegExp(escaped.join("|"), "g") : undefined;
        dirty = false;
      }
      if (matcher) text = text.replace(matcher, redacted);
      return text.replace(/\b(?:Bearer|Basic)\s+\S+/gi, redacted)
        .replace(/([\w-]*(?:token|password|passwd|api[-_]?key|secret|authorization|cookie)[\w-]*\s*[:=]\s*)(?:"[^"\n]*"|[^\s,;&]+)/gi, "$1" + redacted);
    }
    function scrub(value) {
      if (maskPayload && value !== undefined) return redacted;
      if (typeof value === "string") return redactString(value);
      if (value !== null && typeof value !== "object" && secrets.has(String(value))) return redacted;
      if (Array.isArray(value)) return value.map(scrub);
      if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sensitive(key) ? redacted : scrub(item)]));
      return value;
    }
    return {remember, discover, scrub, redactString};
  }
  async function bodyText(response, maximum) {
    if (!response.body) return {text: "", bytes: 0, truncated: false};
    const stream = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "", bytes = 0, truncated = false;
    try {
      while (true) {
        const {value, done} = await stream.read();
        if (done) break;
        const available = maximum - bytes;
        if (value.byteLength > available) {
          truncated = true;
          text += decoder.decode(value.subarray(0, available), {stream: true});
          bytes += available;
          void stream.cancel().catch(() => {});
          break;
        }
        text += decoder.decode(value, {stream: true});
        bytes += value.byteLength;
      }
      return {text: text + decoder.decode(), bytes, truncated};
    } finally {
      stream.releaseLock();
    }
  }
  function rawHeaderWarning(headers) {
    const names = Object.keys(headers).filter(key => /^(?:accept-charset$|accept-encoding$|access-control-request-|connection$|content-length$|cookie2?$|date$|dnt$|expect$|host$|keep-alive$|origin$|permissions-policy$|proxy-|referer$|sec-|te$|trailer$|transfer-encoding$|upgrade$|via$)/i.test(key));
    return names.length ? "The browser may discard or replace these headers: " + names.join(", ") : "";
  }
  function responseSecrets(steps, node, json, redactor) {
    redactor.discover(json);
    for (const target of steps) {
      for (const mapping of target.mappings) {
        if (mapping.kind !== "response" || mapping.source !== node.id || !(mapping.sensitive || mapping.prefix || sensitivePath(mapping.path))) continue;
        try {
          const value = read(json, mapping.sourcePath);
          if (value !== MISSING) redactor.remember(value);
        } catch { /* Non-unique selectors are reported at mapping time. */ }
      }
    }
  }
  async function execute(flow, chain, getEndpoint, env, credentials, session, update) {
    const responses = new Map();
    const redactor = createRedactor(credentials);
    const rawSteps = chain.map(node => {
      const endpoint = getEndpoint(node);
      return {id: node.id, method: endpoint.method, path: endpoint.path, status: "Pending"};
    });
    const startedAt = new Date().toISOString();
    let remaining = limits.execution, stopped = false;
    function publish() {
      update({flow: flow.name, environment: env.name, startedAt, completedAt: session.completedAt, steps: rawSteps.map(step => ({
        ...step, path: redactor.redactString(step.path), request: redactor.scrub(step.request),
        response: step.response && {httpStatus:step.response.httpStatus, truncated:step.response.truncated,
          headers:redactor.scrub(step.response.headers), body:redactor.scrub(step.response.body)}, mappings: redactor.scrub(step.mappings),
        error: redactor.scrub(step.error), warnings: redactor.scrub(step.warnings)
      }))});
    }
    publish();
    for (const [index, node] of chain.entries()) {
      const step = rawSteps[index];
      if (session.cancelled || stopped) {
        step.status = session.cancelled ? "Cancelled" : "Skipped";
        step.error = session.cancelled ? "Run cancelled before this step started." : "A previous step failed. Stop on Error is active.";
        publish();
        continue;
      }
      const started = performance.now();
      step.status = "Running";
      publish();
      let timer;
      let timedOut = false;
      let phase = "mapping";
      try {
        const built = APIFlow.request(node, getEndpoint(node), env, credentials, responses);
        const body = built.body === undefined ? undefined : JSON.stringify(built.body);
        const requestBytes = encoder.encode(JSON.stringify({url: built.url, headers: built.headers, body})).length;
        if (requestBytes > limits.request || requestBytes > remaining) throw Error("Request exceeded the per-request or execution memory limit.");
        remaining -= requestBytes;
        redactor.discover(built.headers);
        redactor.discover(built.body);
        const requestUrl = new URL(built.url);
        for (const [key, value] of requestUrl.searchParams) if (sensitive(key)) redactor.remember(value);
        const headerWarning = rawHeaderWarning(built.headers);
        step.mappings = built.mapped;
        step.warnings = [...built.warnings, ...(headerWarning ? [headerWarning] : [])];
        step.request = {method: step.method, url: built.url, headers: built.headers, ...(body !== undefined ? {body: built.body} : {})};
        const controller = new AbortController();
        session.controller = controller;
        timer = setTimeout(() => { timedOut = true; controller.abort(); }, flow.settings.timeout);
        phase = "network";
        const response = await fetch(built.url, {
          method: step.method, headers: built.headers, body, signal: controller.signal,
          credentials: env.credentials ? "include" : "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer"
        });
        const headers = Object.fromEntries(response.headers);
        redactor.discover(headers);
        step.response = {httpStatus: response.status, headers};
        const headerBytes = encoder.encode(JSON.stringify(headers)).length;
        remaining = Math.max(0, remaining - headerBytes);
        const result = await bodyText(response, Math.min(limits.response, remaining));
        remaining -= result.bytes;
        step.response.truncated = result.truncated;
        const jsonContent = isJson(headers["content-type"] || "");
        let json, hasJson = false;
        if (jsonContent && !result.truncated && result.text) {
          try { json = parse(result.text); hasJson = true; } catch { step.warnings.push("Response JSON was malformed, unsafe, or too complex."); }
        }
        if (hasJson) {
          responseSecrets(chain, node, json, redactor);
          step.response.body = json;
        } else if (result.truncated || jsonContent && result.text) {
          step.warnings.push("The partial or invalid JSON body is hidden to avoid exposing sensitive values.");
        } else {
          const sendsSecret = chain.some(target => target.mappings.some(mapping => mapping.kind === "response" && mapping.source === node.id && (mapping.sensitive || mapping.prefix || sensitivePath(mapping.path))));
          if (sendsSecret && result.text) step.warnings.push("This non-JSON body is hidden because the step supplies a sensitive field.");
          else step.response.body = result.text;
        }
        if (result.truncated) step.warnings.push("Response exceeded the per-response or execution memory limit and was truncated.");
        responses.set(node.id, {json, hasJson});
        step.status = response.ok ? "Success" : "Failed";
        if (!response.ok) step.error = "HTTP " + response.status + " (technical status).";
      } catch (error) {
        if (error.mappings) step.mappings = error.mappings;
        if (error.warnings) step.warnings = error.warnings;
        if (session.cancelled) {
          step.status = "Cancelled";
          step.error = "Run cancelled. The API may already have processed the request.";
        } else {
          step.status = error.missingInput && !flow.settings.stopOnError && index > 0 ? "Skipped" : "Failed";
          step.error = timedOut ? "Request timed out. The API may already have processed the request." :
            phase === "network" ? "Fetch failed. The browser could not distinguish access/CORS, TLS, network, or a blocked redirect." :
            error instanceof TypeError ? "Invalid request configuration, header, or URL encoding." : error.message;
        }
      } finally {
        clearTimeout(timer);
        session.controller = null;
        step.milliseconds = Math.round(performance.now() - started);
        stopped = flow.settings.stopOnError && step.status === "Failed";
        publish();
      }
    }
    responses.clear();
    session.completedAt = new Date().toISOString();
    publish();
  }
  return {limits, createRedactor, execute};
})());
