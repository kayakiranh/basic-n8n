"use strict";
Object.assign(APIFlow, (() => {
  const {isJson, parse} = APIFlow;
  const limits = {import: 5 * 1024 * 1024, response: 768 * 1024, execution: 8 * 1024 * 1024, request: 512 * 1024, nodes: 80};
  const encoder = new TextEncoder();
  let transportMode = "direct";
  function setTransportMode(mode) {
    if (!["direct","proxy"].includes(mode)) throw Error("Unknown transport mode.");
    transportMode = mode;
  }
  function getTransportMode() { return transportMode; }
  async function detectLocalProxy() {
    if (typeof location === "undefined" || !/^https?:$/.test(location.protocol) ||
        !["localhost","127.0.0.1","[::1]"].includes(location.hostname) || location.port !== "5080") return false;
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),2000);
    try {
      const response = await fetch("/api/proxy/status",{signal:controller.signal,cache:"no-store",credentials:"omit",redirect:"error"});
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return false;
      const data = await response.json();
      return data.available === true && data.service === "APIFlow.Proxy";
    } catch { return false; }
    finally { clearTimeout(timer); }
  }
  function proxyError(message) { return Object.assign(Error(message),{proxy:true}); }
  async function transportFetch(url,options={},maximum=limits.response,mode=transportMode) {
    if (mode === "direct") return fetch(url,options);
    if (!/^https?:$/.test(location.protocol)) throw proxyError("Proxy mode requires opening APIFlow from the .NET host at http://localhost:5080.");
    let request, bytes;
    try {
      request = new Request(String(url),{method:options.method || "GET",headers:options.headers,body:options.body});
      bytes = new Uint8Array(await request.arrayBuffer());
    } catch(error) { throw proxyError("Invalid proxy request configuration: "+error.message); }
    if (bytes.length > limits.request) throw proxyError("Proxy request exceeds 512 KiB.");
    let binary = "";
    for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
    let response;
    try {
      response = await fetch("/api/proxy",{
        method:"POST",headers:{"Content-Type":"application/json","X-APIFlow-Proxy":"1"},
        body:JSON.stringify({url:request.url,method:request.method,headers:Object.fromEntries(request.headers),
          bodyBase64:request.body === null ? null : btoa(binary),maximum:Math.max(0,Math.min(limits.import,maximum))}),
        credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:options.signal
      });
    } catch(error) {
      if (options.signal?.aborted) throw error;
      throw proxyError("Cannot reach the same-origin .NET proxy. Open APIFlow from its local .NET host.");
    }
    let payload;
    try { payload = await response.json(); }
    catch {
      if (options.signal?.aborted) throw new DOMException("Request aborted","AbortError");
      throw proxyError("The .NET proxy returned HTTP "+response.status+" without a valid JSON response. Check the local .NET host and its startup configuration.");
    }
    if (!response.ok) throw proxyError("Proxy: "+(typeof payload.error === "string" ? payload.error : "HTTP "+response.status));
    if (!Number.isInteger(payload.status) || payload.status < 100 || payload.status > 599 || typeof payload.bodyBase64 !== "string" || typeof payload.truncated !== "boolean") throw proxyError("Invalid proxy response envelope.");
    let decoded;
    try { decoded = Uint8Array.from(atob(payload.bodyBase64),c=>c.charCodeAt(0)); }
    catch { throw proxyError("The .NET proxy returned invalid response body encoding."); }
    if (decoded.length > maximum) throw proxyError("Proxy response exceeded the requested capture limit.");
    return {status:payload.status,ok:payload.status>=200 && payload.status<300,url:request.url,
      headers:new Map(Object.entries(payload.headers || {}).map(([key,value])=>[key.toLowerCase(),String(value)])),
      body:new Response(decoded).body,proxyTruncated:payload.truncated};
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
      return {text: text + decoder.decode(), bytes, truncated:truncated || response.proxyTruncated === true};
    } finally {
      stream.releaseLock();
    }
  }
  function mixedContentRisk(url,page = typeof location !== "undefined" ? location.href : "") {
    try {
      const target = new URL(url);
      // Loopback HTTP addresses may be considered potentially trustworthy by browsers.
      const loopback = target.hostname === "localhost" || target.hostname.endsWith(".localhost") ||
        /^127\./.test(target.hostname) || target.hostname === "[::1]";
      return new URL(page).protocol === "https:" && target.protocol === "http:" && !loopback;
    } catch { return false; }
  }
  function fetchFailure(url,page) {
    const origin = (()=>{try{return new URL(url).origin;}catch{return "(unknown origin)";}})();
    if (mixedContentRisk(url,page)) return "Fetch failed: this HTTPS page is calling an HTTP server ("+origin+"). Mixed Content may block the request. Edit the node's Server Address to a supported HTTPS URL.";
    return "Fetch failed for "+origin+". Check F12 → Console and Network (including OPTIONS) for CORS, TLS, DNS, mixed content or blocked redirects. No readable HTTP response was received; the server may still have processed the request.";
  }
  function rawHeaderWarning(headers) {
    const names = Object.keys(headers).filter(key => /^(?:accept-charset$|accept-encoding$|access-control-request-|connection$|content-length$|cookie2?$|date$|dnt$|expect$|host$|keep-alive$|origin$|permissions-policy$|proxy-|referer$|sec-|te$|trailer$|transfer-encoding$|upgrade$|via$)/i.test(key));
    return names.length ? "The browser may discard or replace these headers: " + names.join(", ") : "";
  }
  function wireBody(endpoint,built) {
    if (endpoint.soap || built.body === undefined) return built.body;
    const type = endpoint.contentType || "application/json";
    if (!APIFlow.isForm(type)) return JSON.stringify(built.body);
    if (!APIFlow.record(built.body)) throw Error("Form request body must be an object.");
    const multipart = APIFlow.isMultipart(type);
    const form = multipart ? new FormData() : new URLSearchParams();
    for (const [name,value] of Object.entries(built.body)) {
      const field = endpoint.request.find(field => field.location === "body" && field.path.length === 1 && field.path[0] === name);
      if (field?.format === "binary" || field?.type === "file" || field?.type === "array" && endpoint.request.some(f => f.path[0] === name && f.format === "binary")) throw Error("Binary file upload is not supported: "+name);
      const values = Array.isArray(value) ? value : [value];
      const scalar = item => {
        if (item === null || typeof item === "object") throw Error("Form fields must contain non-null scalar values: "+name);
        return String(item);
      };
      if (Array.isArray(value) && !multipart && field?.explode === false) form.append(name,values.map(scalar).join(","));
      else values.forEach(item => form.append(name,scalar(item)));
    }
    return multipart ? form : form.toString();
  }
  async function execute(flow, chain, getEndpoint, session, update) {
    // Validate the execution order independently of the UI; shared dependencies run exactly once.
    chain = APIFlow.chain(flow);
    const responses = new Map();
    const steps = chain.map(node => {
      const endpoint = getEndpoint(node);
      return {id: node.id, method: endpoint.method, path: endpoint.path, ...(endpoint.soap ? {operation:endpoint.name} : {}), status: "Pending"};
    });
    const startedAt = new Date().toISOString();
    let remaining = limits.execution, stopped = false;
    function publish() {
      update({flow: flow.name, startedAt, completedAt: session.completedAt, steps});
    }
    publish();
    for (const [index, node] of chain.entries()) {
      const step = steps[index];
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
        const endpoint = getEndpoint(node);
        const built = APIFlow.request(node, endpoint, responses);
        const body = wireBody(endpoint,built);
        const multipart = APIFlow.isMultipart(endpoint.contentType || "");
        const capturedBody = multipart ? built.body : APIFlow.isForm(endpoint.contentType || "") ? body : built.body;
        const requestBytes = encoder.encode(JSON.stringify({url: built.url, headers: built.headers, body:capturedBody})).length;
        if (requestBytes > limits.request || requestBytes > remaining) throw Error("Request exceeded the per-request or execution memory limit.");
        remaining -= requestBytes;
        const headerWarning = session.transportMode === "proxy" ? "" : rawHeaderWarning(built.headers);
        step.mappings = built.mapped;
        step.warnings = [...built.warnings, ...(headerWarning ? [headerWarning] : [])];
        step.request = {method: step.method, url: built.url, headers: built.headers, ...(body !== undefined ? {body: capturedBody} : {})};
        if (session.transportMode === "proxy") step.warnings.push("Request sent through the configured same-origin .NET proxy.");
        if (multipart) step.warnings.push("Multipart report shows submitted form fields; the browser generates the wire boundary.");
        const controller = new AbortController();
        session.controller = controller;
        timer = setTimeout(() => { timedOut = true; controller.abort(); }, flow.settings.timeout);
        phase = "network";
        const response = await transportFetch(built.url, {
          method: step.method, headers: built.headers, body, signal: controller.signal,
          credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer"
        },Math.min(limits.response,remaining),session.transportMode || "direct");
        phase = "response";
        const headers = Object.fromEntries(response.headers);
        step.response = {httpStatus: response.status, headers};
        responses.set(node.id, {headers});
        const headerBytes = encoder.encode(JSON.stringify(headers)).length;
        remaining = Math.max(0, remaining - headerBytes);
        const result = await bodyText(response, Math.min(limits.response, remaining));
        remaining -= result.bytes;
        step.response.truncated = result.truncated;
        const jsonContent = isJson(headers["content-type"] || "");
        let json, hasJson = false, soapError;
        if (endpoint.soap) {
          if (result.truncated) soapError = "SOAP response was truncated.";
          else if (result.text) {
            try {
              const decoded = APIFlow.decodeSoap(endpoint,result.text);
              soapError = decoded.fault;
              if (!soapError) { json = decoded.data; hasJson = true; }
            } catch (error) { soapError = error.message; }
          } else if (endpoint.soap.expectsResponse) soapError = "SOAP response body is empty.";
        } else if (!result.truncated && result.text && (jsonContent || /^\s*[\[{]/.test(result.text))) {
          try { json = parse(result.text); hasJson = true; } catch { if (jsonContent) step.warnings.push("Response JSON was malformed, unsafe, or too complex."); }
        }
        // A non-JSON response can still be mapped as its entire raw text body.
        if (!endpoint.soap && !result.truncated && result.text && !hasJson && !jsonContent) {
          json = result.text;
          hasJson = true;
        }
        step.response.body = hasJson && !endpoint.soap ? json : result.text;
        if (result.truncated) step.warnings.push("Response exceeded the per-response or execution memory limit and was truncated.");
        responses.set(node.id, {headers, json, hasJson});
        step.status = response.ok && !soapError ? "Success" : "Failed";
        if (soapError || !response.ok) step.error = soapError || "HTTP " + response.status + " (technical status).";
      } catch (error) {
        if (error.mappings) step.mappings = error.mappings;
        if (error.warnings) step.warnings = error.warnings;
        if (session.cancelled) {
          step.status = "Cancelled";
          step.error = "Run cancelled. The API may already have processed the request.";
        } else {
          step.status = error.missingInput && !flow.settings.stopOnError && flow.links.some(link => link.to === node.id) ? "Skipped" : "Failed";
          step.error = timedOut ? "Request timed out. The API may already have processed the request." :
            phase === "network" ? error.proxy ? error.message : fetchFailure(step.request?.url) :
            phase === "response" ? "An HTTP response was received, but reading its body failed: "+error.message :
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
  return {limits, bodyText, execute, wireBody, mixedContentRisk, fetchFailure, transportFetch, setTransportMode, getTransportMode, detectLocalProxy};
})());
