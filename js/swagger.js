"use strict";
window.APIFlow = {};
Object.assign(APIFlow, (() => {
  const blocked = new Set(["__proto__", "constructor", "prototype"]);
  const methods = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
  const own = (object, key) => object != null && Object.hasOwn(object, key);
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const pretty = value => JSON.stringify(value, null, 2);
  const id = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), value => value.toString(36)).join("-");
  function checkKey(key) {
    if (blocked.has(String(key))) throw Error("Unsafe property name.");
    return key;
  }
  function checkData(data, maximum = 180000) {
    const ancestors = new Set();
    let items = 0;
    function visit(value, depth) {
      if (++items > maximum || depth > 65) throw Error("Document is too complex.");
      if (typeof value === "number" && !Number.isFinite(value)) throw Error("Non-finite numbers are unsupported.");
      if (!value || typeof value !== "object") return;
      if (ancestors.has(value)) throw Error("Cyclic YAML aliases are unsupported.");
      ancestors.add(value);
      for (const key of Object.keys(value)) {
        checkKey(key);
        visit(value[key], depth + 1);
      }
      ancestors.delete(value);
    }
    visit(data, 0);
    return data;
  }
  function parse(text, yaml = false) {
    return checkData(yaml ? jsyaml.load(text, {schema: jsyaml.JSON_SCHEMA}) : JSON.parse(text));
  }
  function resolve(root, value, warnings, seen = []) {
    const ref = value?.$ref;
    if (ref === undefined) return {value, seen};
    if (typeof ref !== "string" || !ref.startsWith("#/")) {
      warnings.add("External references are unsupported.");
      return {seen};
    }
    if (seen.includes(ref) || seen.length >= 28) {
      warnings.add("A recursive reference was stopped.");
      return {seen};
    }
    let target;
    try {
      target = decodeURIComponent(ref.slice(2)).split("/").reduce((part, token) => {
        const key = checkKey(token.replaceAll("~1", "/").replaceAll("~0", "~"));
        return own(part, key) ? part[key] : undefined;
      }, root);
    } catch {
      warnings.add("Invalid local reference.");
      return {seen};
    }
    if (target === undefined) warnings.add("A local reference could not be resolved.");
    const siblings = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "$ref"));
    const resolved = resolve(root, target, warnings, [...seen, ref]);
    return {value: record(resolved.value) ? {...resolved.value, ...siblings} : resolved.value, seen: resolved.seen};
  }
  function schemaFields(root, schema, warnings) {
    const fields = new Map();
    let visits = 0;
    function visit(schema, path, required, seen, mode, depth = 0) {
      if (++visits > 1900 || depth > 32) {
        warnings.add("Schema field expansion was limited.");
        return;
      }
      const result = resolve(root, schema, warnings, seen);
      const value = result.value;
      if (!record(value)) return;
      if (value.oneOf || value.anyOf || value.not || value.if || value.patternProperties || value.prefixItems) {
        warnings.add("Some schema constraints require manual mapping and review.");
      }
      const type = value.type || (value.properties ? "object" : value.items ? "array" : "");
      const key = JSON.stringify(path);
      if (type || value.enum || !fields.has(key)) {
        const old = fields.get(key);
        fields.set(key, {path, type: type || old?.type, enum: value.enum || old?.enum, required: Boolean(required || old?.required), nullable: Boolean(value.nullable || value["x-nullable"] || old?.nullable)});
      }
      if (Array.isArray(value.allOf)) {
        for (const part of value.allOf) visit(part, path, required, result.seen, mode, depth + 1);
      }
      const requiredKeys = Array.isArray(value.required) ? value.required : [];
      for (const [name, property] of Object.entries(value.properties || {})) {
        const resolved = resolve(root, property, warnings, result.seen).value;
        if (mode === "request" && resolved?.readOnly || mode === "response" && resolved?.writeOnly) continue;
        visit(property, [...path, name], requiredKeys.includes(name), result.seen, mode, depth + 1);
      }
      if (record(value.items)) visit(value.items, [...path, 0], false, result.seen, mode, depth + 1);
    }
    return {fields, expand(mode) { visit(schema, [], false, [], mode); return [...fields.values()]; }};
  }
  function documentUrl(value) {
    if (typeof value !== "string" || value.length > 4096 || !/^https?:\/\//i.test(value.trim())) {
      throw Error("Enter an absolute HTTP(S) document URL.");
    }
    const address = new URL(value.trim());
    if (address.username || address.password || address.hash) throw Error("Document URLs cannot contain user info or a fragment.");
    return address;
  }
  function serverAddress(root, item, operation, source) {
    let address;
    if (root.swagger === "2.0") {
      const scheme = operation.schemes?.[0] ?? root.schemes?.[0] ?? source?.protocol.slice(0, -1) ?? "https";
      const host = root.host ?? source?.host;
      const path = root.basePath ?? "/";
      if (!host || !path.startsWith("/") || /[\/?#@\\]/.test(host)) throw Error("Invalid Swagger server.");
      address = new URL(scheme + "://" + host + path);
    } else {
      const server = [operation.servers, item.servers, root.servers].find(servers => Array.isArray(servers) && servers.length)?.[0];
      let template = server?.url ?? "/";
      if (typeof template !== "string" || !template.trim()) throw Error("Invalid OpenAPI server.");
      template = template.replace(/\{([^{}]+)\}/g, (_, name) => {
        const value = own(server?.variables, name) ? server.variables[name]?.default : undefined;
        if (typeof value !== "string") throw Error("The server variable needs a default value.");
        return value;
      });
      if (/[{}]/.test(template)) throw Error("Unresolved server variable.");
      address = new URL(template, source);
    }
    if (!["http:", "https:"].includes(address.protocol) || address.username || address.password || address.search || address.hash) {
      throw Error("Invalid HTTP(S) API base URL.");
    }
    return address.href;
  }
  const isJson = value => /(?:\/|\+)json(?:\s*;|$)/i.test(value);
  function safePath(path) {
    if (typeof path !== "string" || path.length > 2048 || !path.startsWith("/") || /[?#\\\x00-\x20\x7f]/.test(path) || path.startsWith("//") || path.split("/").some(part => /^(?:\.|%2e){1,2}$/i.test(part))) throw Error("Unsupported endpoint path.");
    return path;
  }
  function findEndpoint(index, node) {
    return index.get(node.doc)?.endpoints.find(item => item.method === node.method && (node.operation === undefined ? item.operation === undefined && item.path === node.path : item.operation === node.operation));
  }
  function inspect(doc) {
    if (typeof doc.wsdl === "string") return APIFlow.inspectSoap(doc);
    const root = doc.spec;
    if (!record(root) || !record(root.paths) || !(root.swagger === "2.0" || /^3\.\d+\.\d+/.test(root.openapi))) throw Error("Expected Swagger 2.0 or OpenAPI 3.x with paths.");
    const v2 = root.swagger === "2.0";
    const source = doc.sourceUrl === undefined ? undefined : documentUrl(doc.sourceUrl);
    const warnings = new Set();
    const endpoints = [];
    let fieldCount = 0;
    for (const [path, itemRef] of Object.entries(root.paths)) {
      if (path.startsWith("x-")) continue;
      try { safePath(path); } catch { warnings.add("An unsupported endpoint path was ignored."); continue; }
      const item = resolve(root, itemRef, warnings).value;
      for (const method of methods) {
        const operation = item?.[method];
        if (!record(operation)) continue;
        if (method === "trace") { warnings.add("The browser does not support TRACE."); continue; }
        const request = [];
        const params = new Map();
        for (const list of [item.parameters, operation.parameters]) {
          if (!Array.isArray(list)) continue;
          for (const raw of list) {
            const param = resolve(root, raw, warnings).value;
            if (typeof param?.name === "string" && !blocked.has(param.name)) params.set(JSON.stringify([param.in, param.name]), param);
          }
        }
        let contentType = "";
        let bodyRequired = false;
        const body = resolve(root, operation.requestBody, warnings).value;
        const consumes = operation.consumes || root.consumes;
        if (body?.content) {
          const types = Object.keys(body.content);
          contentType = types.find(isJson) || "";
          bodyRequired = Boolean(body.required);
          if (types.some(type => !isJson(type))) warnings.add("Request bodies support JSON content types only.");
          if (contentType) request.push(...schemaFields(root, body.content[contentType]?.schema, warnings).expand("request").map(field => ({...field, location: "body"})));
        }
        for (const param of params.values()) {
          if (v2 && param.in === "body") {
            contentType = Array.isArray(consumes) ? consumes.find(isJson) || "" : "application/json";
            bodyRequired = Boolean(param.required);
            if (!contentType) warnings.add("Request bodies support JSON content types only.");
            if (contentType) request.push(...schemaFields(root, param.schema, warnings).expand("request").map(field => ({...field, location: "body"})));
            continue;
          }
          if (!["path", "query", "header"].includes(param.in)) {
            warnings.add("Cookie and form parameters are not mapped by this MVP.");
            continue;
          }
          const shape = resolve(root, param.schema || param, warnings).value;
          if (param.style && !["form", "simple"].includes(param.style) || shape?.type === "object" || param.collectionFormat && !["csv", "multi"].includes(param.collectionFormat)) {
            warnings.add("Some parameter serialization styles need manual review.");
          }
          request.push({location: param.in, path: [param.name], required: param.in === "path" || Boolean(param.required), type: shape?.type, enum: shape?.enum, nullable: shape?.nullable, explode: param.explode ?? (v2 ? param.collectionFormat === "multi" : !param.style || param.style === "form")});
        }
        for (const match of path.matchAll(/\{([^{}]+)\}/g)) {
          if (!request.some(field => field.location === "path" && field.path[0] === match[1])) request.push({location: "path", path: [match[1]], required: true});
        }
        const responses = [];
        for (const [status, responseRef] of Object.entries(operation.responses || {})) {
          const response = resolve(root, responseRef, warnings).value;
          const variants = v2 && response ? (operation.produces || root.produces || ["application/json"]).map(type => [type, response.schema]) :
            Object.entries(response?.content || {}).map(([type, part]) => [type, part?.schema]);
          for (const [type, schema] of variants.length ? variants : [["", undefined]]) {
            responses.push({status, type, headers:Object.keys(response?.headers || {}), fields: isJson(type) ? schemaFields(root, schema, warnings).expand("response") : []});
          }
        }
        fieldCount += request.length + responses.reduce((count, response) => count + response.fields.length, 0);
        if (fieldCount > 50000) throw Error("The document exceeds the expanded schema field limit.");
        if (endpoints.length >= 500) throw Error("A document can contain at most 500 endpoints.");
        let baseUrl;
        try { baseUrl = serverAddress(root, item, operation, source); }
        catch { warnings.add("Some operations have no usable HTTP(S) server. Check the API definition and its document URL."); }
        endpoints.push({
          baseUrl, path, method: method.toUpperCase(), request, responses, contentType, bodyRequired,
          name: String(operation.summary || operation.operationId || path),
          search: [doc.name, method, path, operation.operationId, operation.summary, operation.description, operation.tags].join(" ").toLowerCase()
        });
      }
    }
    return {endpoints, warnings: [...warnings]};
  }
  return {own, record, pretty, id, checkKey, checkData, parse, documentUrl, isJson, safePath, inspect, findEndpoint};
})());
