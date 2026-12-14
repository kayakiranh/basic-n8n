"use strict";
Object.assign(APIFlow, (() => {
  const {record, own, parse, pretty, inspect, limits, pointer, parsePath, documentUrl, bodyText} = APIFlow;
  function newFlow() {
    return {schemaVersion: 2, name: "Untitled flow", description: "", documents: [], nodes: [], links: [], settings: {stopOnError: true, timeout: 10000}};
  }
  function assert(condition, message) { if (!condition) throw Error(message); }
  const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
  const bounded = (value, max) => typeof value === "string" && value.length <= max;
  const xy = value => Number.isFinite(value) && value >= 0 && value <= 2700;
  const httpHeader = value => typeof value === "string" && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value);
  function normalizeMapping(mapping) {
    assert(record(mapping) && ["body", "query", "path", "header"].includes(mapping.location) &&
      ["manual", "response", "omit"].includes(mapping.kind) && Array.isArray(mapping.path) &&
      mapping.path.every(part => typeof part === "string" || Number.isInteger(part)), "Invalid mapping.");
    const path = parsePath(pointer(mapping.path));
    assert(mapping.location === "body" || path.length === 1 && path[0], "Header, path and query targets require one field name.");
    if (mapping.location === "header") assert(httpHeader(path[0]) && !["constructor", "prototype", "__proto__"].includes(path[0].toLowerCase()), "Invalid header name.");
    assert(typeof mapping.prefix === "boolean" && (!mapping.prefix || mapping.location === "header"), "Bearer prefix is available for header mappings.");
    const result = {location: mapping.location, path, kind: mapping.kind, prefix: mapping.prefix};
    if (mapping.kind === "manual") {
      assert(own(mapping, "value"), "A manual mapping requires a value.");
      assert(pretty(mapping.value).length <= limits.request, "Manual value is too large.");
      result.value = mapping.value;
    }
    if (mapping.kind === "response") {
      assert(validId(mapping.source), "Invalid response source.");
      result.source = mapping.source;
      if (mapping.sourceHeader !== undefined) {
        assert(httpHeader(mapping.sourceHeader) && bounded(mapping.sourceHeader,256), "Enter a valid response header name.");
        const name = mapping.sourceHeader.toLowerCase();
        APIFlow.checkKey(name);
        result.sourceHeader = name;
      } else {
        assert(Array.isArray(mapping.sourcePath) && mapping.sourcePath.every(part => typeof part === "string" || Number.isInteger(part) || record(part) && bounded(part.key, 200) && (part.value === null || ["number", "string", "boolean"].includes(typeof part.value))), "Invalid response body path.");
        result.sourcePath = parsePath(pointer(mapping.sourcePath), true);
      }
    }
    return result;
  }
  function normalizeRequestExample(fields) {
    if (fields === undefined) return undefined;
    assert(Array.isArray(fields) && fields.length <= 500,"Invalid request example fields.");
    return fields.map(field => {
      assert(record(field) && Array.isArray(field.path) && field.path.length <= 21 &&
        field.path.every(part => typeof part === "string" || part === 0) &&
        (field.namespace === undefined || bounded(field.namespace,2048)) &&
        (field.type === undefined || ["object","array","string","number","boolean","null"].includes(field.type)), "Invalid request example field.");
      const path = field.path.map(part => APIFlow.checkKey(part));
      return {path, location:"body", inferred:true, type:field.type,
        ...(field.namespace !== undefined ? {namespace:field.namespace} : {})};
    });
  }
  function normalizeResponseExample(fields) {
    if (fields === undefined) return undefined;
    // Persist the user-provided schema paths and scalar samples; never promote these to execution data.
    const normalized = normalizeRequestExample(fields);
    return normalized.map((field,index)=>{
      const raw = fields[index];
      const example = raw.example;
      const hasScalar = own(raw,"example") && (example === null || ["boolean","number","string"].includes(typeof example)) &&
        (typeof example !== "string" || example.length <= 10000);
      const {location,...rest} = field;
      return {...rest,...(hasScalar ? {example} : {})};
    });
  }
  function normalizeFlow(raw) {
    APIFlow.checkData(raw);
    assert(record(raw) && [1, 2].includes(raw.schemaVersion), "Unsupported flow schema version.");
    assert(bounded(raw.name, 120) && bounded(raw.description, 1000) && Array.isArray(raw.documents) && raw.documents.length <= 20 &&
      Array.isArray(raw.nodes) && raw.nodes.length <= limits.nodes && Array.isArray(raw.links) && raw.links.length <= APIFlow.MAX_LINKS,
    "Invalid flow structure or workspace limits exceeded.");
    const index = new Map();
    const documents = raw.documents.map(doc => {
      assert(record(doc) && validId(doc.id) && !index.has(doc.id) && bounded(doc.name, 200), "Invalid or duplicate API document.");
      const clean = {id: doc.id, name: doc.name};
      if (typeof doc.wsdl === "string") {
        assert(!own(doc,"spec") && doc.wsdl.length <= limits.import, "Invalid WSDL document.");
        clean.wsdl = doc.wsdl;
      } else clean.spec = doc.spec;
      if (doc.sourceUrl !== undefined) clean.sourceUrl = documentUrl(doc.sourceUrl).href;
      if (doc.requestedUrl !== undefined) clean.requestedUrl = documentUrl(doc.requestedUrl).href;
      index.set(doc.id, inspect(clean));
      return clean;
    });
    let removedBindings = 0;
    const nodeIds = new Set();
    const nodes = raw.nodes.map(node => {
      assert(record(node) && validId(node.id) && !nodeIds.has(node.id) && bounded(node.path, 2048) &&
        index.has(node.doc) && ["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS"].includes(node.method) &&
        (node.operation === undefined || bounded(node.operation,1000) && Boolean(node.operation)) &&
        xy(node.x) && xy(node.y) && Array.isArray(node.mappings) && node.mappings.length <= 180 && typeof node.allowInvalid === "boolean", "Invalid node, endpoint or coordinate.");
      APIFlow.safePath(node.path);
      nodeIds.add(node.id);
      const mappings = node.mappings.filter(mapping => {
        const retired = raw.schemaVersion === 1 && ["env", "secret"].includes(mapping?.kind);
        if (retired) removedBindings++;
        return !retired;
      }).map(normalizeMapping);
      APIFlow.validateMappings(mappings);
      const requestExample = normalizeRequestExample(node.requestExample);
      const responseExample = normalizeResponseExample(node.responseExample);
      const serverOverride = node.serverOverride === undefined ? undefined : APIFlow.serverOverride(node.serverOverride);
      let soapRequestXml;
      if (node.soapRequestXml !== undefined) {
        assert(typeof node.soapRequestXml === "string" && node.soapRequestXml.length <= limits.request &&
          !mappings.some(mapping => mapping.location === "body"),"Invalid saved SOAP XML request.");
        const endpoint = APIFlow.findEndpoint(index,node);
        // Unavailable operations remain editable after an API update; validate against the binding when available.
        soapRequestXml = endpoint ? APIFlow.normalizeSoapRequestXml(endpoint,node.soapRequestXml) : node.soapRequestXml;
      }
      return {id: node.id, doc: node.doc, method: node.method, path: node.path, ...(node.operation !== undefined ? {operation:node.operation} : {}),
        x: node.x, y: node.y, mappings, allowInvalid: node.allowInvalid, ...(requestExample?.length ? {requestExample} : {}),
        ...(soapRequestXml !== undefined ? {soapRequestXml} : {}),
        ...(serverOverride !== undefined ? {serverOverride} : {}),
        ...(responseExample?.length ? {responseExample} : {})};
    });
    for (const node of nodes) for (const mapping of node.mappings) {
      if (mapping.kind === "response") assert(nodeIds.has(mapping.source) && node.id !== mapping.source, "Invalid response mapping reference.");
    }
    const links = raw.links.map(link => {
      assert(record(link) && nodeIds.has(link.from) && nodeIds.has(link.to) && link.from !== link.to,"Invalid flow connection.");
      return {from:link.from,to:link.to};
    });
    // Drafts can contain disconnected nodes, but duplicate edges and cycles are always invalid.
    APIFlow.executionOrder({nodes,links});
    const {settings} = raw;
    assert(record(settings) && typeof settings.stopOnError === "boolean" && Number.isInteger(settings.timeout) && settings.timeout >= 100 && settings.timeout <= 120000, "Invalid timeout or error settings.");
    const result = {schemaVersion: 2, name: raw.name, description: raw.description, documents, nodes, links, settings: {stopOnError: settings.stopOnError, timeout: settings.timeout}};
    for (const node of nodes) {
      const previous = APIFlow.preceding(result, node.id);
      for (const mapping of node.mappings) assert(mapping.kind !== "response" || previous.some(source => source.id === mapping.source), "Response mappings must point to an earlier connected node.");
    }
    return {flow: result, index, removedBindings};
  }
  async function readFile(file) {
    assert(file && file.size <= limits.import, "Select a file smaller than 5 MiB.");
    return parse(await file.text());
  }
  async function loadApi(value, maximum = limits.import, mode = APIFlow.getTransportMode()) {
    const source = documentUrl(value);
    const controller = new AbortController();
    const timeoutMs = mode === "proxy" ? 30000 : 15000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const target = source.origin + source.pathname;
    const transport = mode === "proxy" ? ".NET proxy" : "Direct browser";
    let finalUrl, media, text, phase = "fetch";
    try {
      const response = await APIFlow.transportFetch(source, {
        signal: controller.signal, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer"
      },maximum,mode);
      phase = "response";
      if (response.status >= 300 && response.status < 400 && mode === "proxy") {
        let destination = "";
        try {
          const redirect = new URL(response.headers.get("location"),source);
          if (response.headers.get("location") && /^https?:$/.test(redirect.protocol)) destination = " Redirect destination: "+redirect.origin+redirect.pathname+".";
        } catch { /* No usable redirect target. */ }
        throw Error("Document URL returned HTTP "+response.status+". Proxy redirects are disabled; enter the final document URL."+destination);
      }
      assert(response.ok, "Document request returned HTTP " + response.status + " via "+transport+" ("+target+").");
      media = response.headers.get("content-type") || "";
      assert(!media.toLowerCase().includes("text/html"), "The server returned HTML instead of an API document. Enter the direct JSON/YAML/WSDL URL; an authentication or login page may also cause this error.");
      finalUrl = documentUrl(response.url || source.href).href;
      const content = await bodyText(response, maximum);
      assert(!content.truncated, "The document exceeds the remaining 5 MiB workspace limit.");
      text = content.text;
    } catch (error) {
      if (controller.signal.aborted) throw Error("Timed out loading the API document via "+transport+" after "+timeoutMs/1000+" seconds: "+target+".");
      if (error.proxy) throw error;
      if (error instanceof TypeError) {
        if (phase === "response") throw Error("The document response could not be read via "+transport+": "+error.message);
        if (mode === "proxy") throw Error("Proxy document request failed: "+error.message+" ("+target+").");
        throw Error(APIFlow.fetchFailure(target)+" Transport: Direct browser. If using the local .NET host, select .NET proxy and retry the import.");
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    assert(text.trim(), "The document response was empty: "+target+".");
    if (/^\s*</.test(text)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try { return {wsdl:await APIFlow.expandSoapSchemas(text,finalUrl,maximum,controller.signal,mode),sourceUrl:finalUrl}; }
      finally { clearTimeout(timer); }
    }
    let spec;
    try {
      const path = new URL(finalUrl).pathname;
      const yaml = /\b(?:yaml|yml)\b/i.test(media) || /\.ya?ml$/i.test(path);
      spec = parse(text, yaml || !/^\s*[\[{]/.test(text));
    } catch {
      throw Error("The response is not a supported JSON or YAML API document.");
    }
    return {spec, sourceUrl: finalUrl};
  }
  function download(blob, name) {
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 55) || "api-flow";
  function saveFlow(flow) {
    const {flow: clean} = normalizeFlow(flow);
    const file = new Blob([pretty(clean)], {type: "application/json"});
    assert(file.size <= limits.import, "The flow exceeds the 5 MiB import limit.");
    download(file, slug(flow.name) + ".flow.json");
  }
  const escape = value => String(value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
  function htmlReport(report) {
    const {steps} = report;
    return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(report.flow) + ' · APIFlow report</title><style>body{font:16px system-ui;margin:32px auto;max-width:1000px;padding:0 20px;color:#14213b}h1{margin-bottom:4px}details{border:1px solid #cad3e4;border-radius:8px;margin:12px 0;padding:12px}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef2f8;padding:12px}</style><h1>' +
      escape(report.flow) + "</h1><p>" + escape(report.startedAt) + "</p><p>Execution statuses describe HTTP and transport outcomes.</p>" +
      steps.map((step, index) => "<details><summary>" + escape((index + 1) + ". " + step.method + " " + (step.operation || step.path) + " · " + step.status + (step.response ? " " + step.response.httpStatus : "")) +
        "</summary><pre>" + escape(pretty(step)) + "</pre></details>").join("") + "</html>";
  }
  function fromHtml(text) {
    const template = document.createElement("template");
    template.innerHTML = text;
    const title = template.content.querySelector("title");
    const name = template.content.querySelector("h1")?.textContent;
    const startedAt = template.content.querySelector("h1 + p")?.textContent.split(" · ").at(-1);
    assert(title?.textContent === name + " · APIFlow report", "Expected an APIFlow HTML report.");
    const steps = [...template.content.querySelectorAll("details > pre")];
    assert(steps.length > 0 && steps.length <= limits.nodes, "Invalid HTML report steps.");
    return {flow:name,startedAt,steps:steps.map(step => JSON.parse(step.textContent))};
  }
  async function importReport(file) {
    const maximum = limits.execution * 8;
    assert(file && file.size <= maximum, "The report exceeds the 64 MiB import limit.");
    let report;
    try {
      if (/\.zip$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let selected = false;
        const entries = fflate.unzipSync(bytes, {filter:entry => {
          if (selected || entry.name !== "report.json" || entry.originalSize > maximum) return false;
          selected = true;
          return true;
        }});
        assert(own(entries,"report.json"), "The ZIP must contain an APIFlow report.json.");
        report = JSON.parse(fflate.strFromU8(entries["report.json"]));
      } else {
        const text = await file.text();
        report = /\.html?$/i.test(file.name) ? fromHtml(text) : JSON.parse(text);
      }
      APIFlow.checkData(report, 1800000);
    } catch (error) {
      throw Error("Could not read the APIFlow report: " + error.message);
    }
    assert(record(report) && bounded(report.flow, 120) && Number.isFinite(Date.parse(report.startedAt)) &&
      Array.isArray(report.steps) && report.steps.length > 0 && report.steps.length <= limits.nodes, "Invalid APIFlow report.");
    const ids = new Set();
    for (const step of report.steps) {
      assert(record(step) && validId(step.id) && !ids.has(step.id) && bounded(step.method, 12) && bounded(step.path, 4096) &&
        ["Pending","Running","Success","Failed","Skipped","Cancelled"].includes(step.status) &&
        (step.operation === undefined || bounded(step.operation,1000)) &&
        (step.error === undefined || bounded(step.error,12000)) &&
        (step.request === undefined || record(step.request)) &&
        (step.response === undefined || record(step.response) && Number.isInteger(step.response.httpStatus)), "Invalid APIFlow report step.");
      ids.add(step.id);
    }
    return report;
  }
  function saveReport(report, format) {
    const name = slug(report.flow) + "-results";
    if (format === "json") download(new Blob([pretty(report)], {type:"application/json"}), name + ".json");
    if (format === "html") download(new Blob([htmlReport(report)], {type:"text/html;charset=utf-8"}), name + ".html");
    if (format === "zip") {
      const asBytes = fflate.strToU8;
      const entries = {"report.json": asBytes(pretty(report)), "report.html": asBytes(htmlReport(report))};
      for (const [index, step] of report.steps.entries()) {
        const prefix = "steps/" + String(index + 1).padStart(2, "0") + "/";
        if (step.request) entries[prefix + "request.json"] = asBytes(pretty(step.request));
        if (step.response) entries[prefix + "response.json"] = asBytes(pretty(step.response));
        if (step.error) entries[prefix + "error.txt"] = asBytes(step.error);
        entries[prefix + "status.json"] = asBytes(pretty({status:step.status, milliseconds:step.milliseconds, warnings:step.warnings, mappings:step.mappings}));
      }
      download(new Blob([fflate.zipSync(entries, {level: 1})], {type:"application/zip"}), name + ".zip");
    }
  }
  return {newFlow, normalizeFlow, normalizeMapping, normalizeRequestExample, normalizeResponseExample, readFile, loadApi, saveFlow, saveReport, importReport};
})());
