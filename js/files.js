"use strict";
Object.assign(APIFlow, (() => {
  const {id, record, own, parse, pretty, checkKey, inspect, limits, sensitive, sensitivePath, pointer, parsePath} = APIFlow;
  const initialEnvironment = () => ({id: id(), name: "TEST", bases: {}, headers: {}, variables: {}, auth: {}, credentials: false});
  function newFlow() {
    const environment = initialEnvironment();
    return {schemaVersion: 1, name: "Untitled flow", description: "", documents: [], environments: [environment], activeEnvironment: environment.id, nodes: [], links: [], settings: {stopOnError: true, timeout: 10000}};
  }
  function assert(condition, message) { if (!condition) throw Error(message); }
  const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
  const bounded = (value, max) => typeof value === "string" && value.length <= max;
  const xy = value => Number.isFinite(value) && value >= 0 && value <= 2700;
  const httpHeader = value => typeof value === "string" && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value);
  const schemaDictionaries = new Set(["paths", "properties", "patternProperties", "definitions", "$defs", "schemas", "parameters", "headers", "responses", "requestBodies", "securitySchemes", "content", "mapping"]);
  const exampleAnnotations = new Set(["example", "examples", "x-example", "x-examples", "x-ms-examples", "externalValue"]);
  function cleanSpec(value, dictionary = false, secret = false) {
    if (Array.isArray(value)) return value.map(item => cleanSpec(item));
    if (!record(value)) return value;
    const name = typeof value.name === "string" ? value.name : "";
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
      if (!dictionary && (exampleAnnotations.has(key) || (secret || sensitive(name)) && ["default", "enum", "const"].includes(key))) return [];
      return [[key, cleanSpec(item, !dictionary && schemaDictionaries.has(key) && record(item), dictionary && sensitive(key) || !dictionary && secret)]];
    }));
  }
  function containsSensitive(value) {
    return value && typeof value === "object" && Object.entries(value).some(([key, item]) => sensitive(key) || containsSensitive(item));
  }
  function validateEnvironment(env, documents) {
    assert(record(env) && validId(env.id) && bounded(env.name, 80) && env.name.trim() && record(env.bases) && record(env.headers) && record(env.variables) && record(env.auth ?? {}) && typeof env.credentials === "boolean", "Invalid environment.");
    const bases = {};
    for (const [doc, address] of Object.entries(env.bases)) {
      assert(documents.has(doc) && bounded(address, 2048), "Invalid environment API reference.");
      if (address.trim()) bases[doc] = APIFlow.url(address).href;
    }
    for (const [key, value] of Object.entries(env.headers)) {
      assert(httpHeader(key) && !sensitive(key) && bounded(value, 4096), "Normal headers must be valid strings without secret names.");
      try { new Headers([[key, value]]); } catch { throw Error("Invalid normal header value."); }
      checkKey(key.toLowerCase());
    }
    assert(!containsSensitive(env.variables), "Use session secrets for sensitive environment values.");
    const auth = {};
    for (const [doc, value] of Object.entries(env.auth ?? {})) {
      assert(documents.has(doc) && record(value) && ["bearer", "basic", "api-key"].includes(value.kind) && validId(value.key), "Invalid API authentication configuration.");
      if (value.kind === "api-key") assert(httpHeader(value.header), "Enter a valid API key header name.");
      auth[doc] = {kind: value.kind, key: value.key, ...(value.kind === "api-key" ? {header: value.header} : {})};
    }
    return {id: env.id, name: env.name, bases, headers: env.headers, variables: env.variables, auth, credentials: env.credentials};
  }
  function normalizeMapping(mapping) {
    assert(record(mapping) && ["body", "query", "path", "header"].includes(mapping.location) &&
      ["manual", "env", "secret", "response", "omit"].includes(mapping.kind) && Array.isArray(mapping.path) &&
      mapping.path.every(part => typeof part === "string" || Number.isInteger(part)), "Invalid mapping.");
    const path = parsePath(pointer(mapping.path));
    assert(mapping.location === "body" || path.length === 1 && path[0], "Header, path and query targets require one field name.");
    if (mapping.location === "header") assert(httpHeader(path[0]) && !["constructor", "prototype", "__proto__"].includes(path[0].toLowerCase()), "Invalid header name.");
    assert(typeof mapping.prefix === "boolean" && (!mapping.prefix || mapping.location === "header"), "Bearer prefix is available for header mappings.");
    assert(mapping.sensitive === undefined || typeof mapping.sensitive === "boolean", "Invalid sensitive mapping flag.");
    const result = {location: mapping.location, path, kind: mapping.kind, prefix: mapping.prefix, ...(mapping.sensitive ? {sensitive:true} : {})};
    if (mapping.kind === "manual") {
      assert(own(mapping, "value") && !mapping.prefix && !mapping.sensitive && !sensitivePath(path), "Use a session secret or response mapping for sensitive fields.");
      assert(!containsSensitive(mapping.value), "Map sensitive properties individually using a session secret.");
      assert(APIFlow.pretty(mapping.value).length <= limits.request, "Manual value is too large.");
      result.value = mapping.value;
    }
    if (["secret", "env"].includes(mapping.kind)) {
      assert(bounded(mapping.key, 120) && mapping.key && !mapping.key.includes("\n"), "Enter a secret or variable name.");
      checkKey(mapping.key);
      assert(mapping.kind !== "env" || !sensitivePath(path) && !mapping.sensitive && !mapping.prefix, "Use a session secret or response mapping for sensitive fields.");
      result.key = mapping.key;
    }
    if (mapping.kind === "response") {
      assert(validId(mapping.source) && Array.isArray(mapping.sourcePath) && mapping.sourcePath.every(part => typeof part === "string" || Number.isInteger(part) || record(part) && bounded(part.key, 200) && (part.value === null || ["number", "string", "boolean"].includes(typeof part.value))), "Invalid response source.");
      if (sensitivePath(path) || mapping.sensitive || mapping.prefix) assert(!mapping.sourcePath.some(record), "Use positional selection for secret fields to avoid saving a sensitive filter value.");
      result.source = mapping.source;
      result.sourcePath = parsePath(pointer(mapping.sourcePath), true);
    }
    return result;
  }
  function normalizeFlow(raw) {
    APIFlow.checkData(raw);
    assert(record(raw) && raw.schemaVersion === 1, "Unsupported flow schema version.");
    assert(bounded(raw.name, 120) && bounded(raw.description, 1000) && Array.isArray(raw.documents) && raw.documents.length <= 20 &&
      Array.isArray(raw.environments) && raw.environments.length >= 1 && raw.environments.length <= 20 &&
      Array.isArray(raw.nodes) && raw.nodes.length <= limits.nodes && Array.isArray(raw.links) && raw.links.length <= limits.nodes,
    "Invalid flow structure or workspace limits exceeded.");
    const index = new Map();
    const documents = raw.documents.map(doc => {
      assert(record(doc) && validId(doc.id) && !index.has(doc.id) && bounded(doc.name, 200), "Invalid or duplicate API document.");
      const clean = {id: doc.id, name: doc.name, spec: doc.spec};
      index.set(doc.id, inspect(clean));
      return clean;
    });
    const environments = raw.environments.map(env => validateEnvironment(env, index));
    const envIds = new Set(environments.map(env => env.id));
    assert(envIds.size === environments.length && envIds.has(raw.activeEnvironment), "Invalid or duplicate environment selection.");
    const nodeIds = new Set();
    const nodes = raw.nodes.map(node => {
      assert(record(node) && validId(node.id) && !nodeIds.has(node.id) && bounded(node.path, 2048) &&
        index.get(node.doc)?.endpoints.some(endpoint => endpoint.path === node.path && endpoint.method === node.method) &&
        xy(node.x) && xy(node.y) && Array.isArray(node.mappings) && node.mappings.length <= 180 && typeof node.allowInvalid === "boolean", "Invalid node, endpoint or coordinate.");
      nodeIds.add(node.id);
      const mappings = node.mappings.map(normalizeMapping);
      APIFlow.validateMappings(mappings);
      return {id: node.id, doc: node.doc, method: node.method, path: node.path, x: node.x, y: node.y, mappings, allowInvalid: node.allowInvalid};
    });
    for (const node of nodes) for (const mapping of node.mappings) {
      if (mapping.kind === "response") assert(nodeIds.has(mapping.source) && node.id !== mapping.source, "Invalid response mapping reference.");
    }
    const fromIds = new Set(), toIds = new Set();
    const links = raw.links.map(link => {
      assert(record(link) && nodeIds.has(link.from) && nodeIds.has(link.to) && link.from !== link.to &&
        !fromIds.has(link.from) && !toIds.has(link.to), "Invalid flow connection.");
      fromIds.add(link.from);
      toIds.add(link.to);
      return {from: link.from, to: link.to};
    });
    const next = new Map(links.map(link => [link.from, link.to]));
    for (const start of nodeIds) {
      const seen = new Set();
      for (let step = start; step; step = next.get(step)) {
        assert(!seen.has(step), "Cycles are unsupported.");
        seen.add(step);
      }
    }
    const {settings} = raw;
    assert(record(settings) && typeof settings.stopOnError === "boolean" && Number.isInteger(settings.timeout) && settings.timeout >= 100 && settings.timeout <= 120000, "Invalid timeout or error settings.");
    const result = {schemaVersion: 1, name: raw.name, description: raw.description, documents, environments, activeEnvironment: raw.activeEnvironment, nodes, links, settings: {stopOnError: settings.stopOnError, timeout: settings.timeout}};
    for (const node of nodes) {
      const previous = APIFlow.preceding(result, node.id);
      for (const mapping of node.mappings) assert(mapping.kind !== "response" || previous.some(source => source.id === mapping.source), "Response mappings must point to an earlier connected node.");
    }
    return {flow: result, index};
  }
  async function readFile(file, yaml = false) {
    assert(file && file.size <= limits.import, "Select a file smaller than 5 MiB.");
    return parse(await file.text(), yaml && !/\.json$/i.test(file.name));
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
    clean.documents = clean.documents.map(doc => ({...doc, spec: cleanSpec(doc.spec)}));
    const file = new Blob([pretty(clean)], {type: "application/json"});
    assert(file.size <= limits.import, "The flow exceeds the 5 MiB import limit.");
    download(file, slug(flow.name) + ".flow.json");
  }
  const escape = value => String(value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
  function htmlReport(report) {
    const {steps} = report;
    return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(report.flow) + ' · APIFlow report</title><style>body{font:16px system-ui;margin:32px auto;max-width:1000px;padding:0 20px;color:#14213b}h1{margin-bottom:4px}details{border:1px solid #cad3e4;border-radius:8px;margin:12px 0;padding:12px}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef2f8;padding:12px}</style><h1>' +
      escape(report.flow) + "</h1><p>" + escape(report.environment + " · " + report.startedAt) + "</p><p>Execution statuses describe HTTP and transport outcomes.</p>" +
      steps.map((step, index) => "<details><summary>" + escape((index + 1) + ". " + step.method + " " + step.path + " · " + step.status + (step.response ? " " + step.response.httpStatus : "")) +
        "</summary><pre>" + escape(pretty(step)) + "</pre></details>").join("") + "</html>";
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
  return {newFlow, initialEnvironment, validateEnvironment, normalizeFlow, normalizeMapping, readFile, saveFlow, saveReport};
})());
