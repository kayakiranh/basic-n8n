"use strict";
Object.assign(APIFlow, (() => {
  const {own, record, checkKey, pretty} = APIFlow;
  const MISSING = Symbol("missing");
  const pattern = /password|passwd|passphrase|secret|credential|authorization|cookie|token|api[-_ ]?key|subscription[-_ ]?key|private[-_ ]?key|client[-_ ]?secret|^pin$/i;
  const sensitive = name => pattern.test(String(name));
  const sensitivePath = path => path.some(part => typeof part !== "object" && sensitive(part));
  const pointer = path => path.map(part => "/" + (record(part) ? "[" + part.key + "=" + JSON.stringify(part.value) + "]" : String(part)).replaceAll("~", "~0").replaceAll("/", "~1")).join("");
  function parsePath(text, filters = false) {
    if (text === "") return [];
    if (!text.startsWith("/")) throw Error("Use a JSON pointer starting with /.");
    const parts = text.slice(1).split("/").map(raw => {
      if (/~(?![01])/.test(raw)) throw Error("Invalid JSON pointer escape.");
      const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
      if (filters && part !== "[first]" && part.startsWith("[") && part.endsWith("]")) {
        const match = /^\[([^=]+)=(.*)\]$/.exec(part);
        if (!match) throw Error("Use [property=JSON value] for filters.");
        const value = JSON.parse(match[2]);
        if (value !== null && !["number", "string", "boolean"].includes(typeof value)) throw Error("Filter values must be scalar JSON values.");
        return {key: checkKey(match[1]), value};
      }
      return checkKey(part);
    });
    if (parts.length > 32) throw Error("Mapping paths can have at most 32 segments.");
    return parts;
  }
  function read(data, path) {
    let value = data;
    for (const part of path) {
      if (record(part)) {
        if (!Array.isArray(value)) return MISSING;
        const matches = value.filter(item => record(item) && own(item, part.key) && item[part.key] === part.value);
        if (matches.length > 1) throw Error("The array filter matched more than one item.");
        if (matches.length === 0) return MISSING;
        value = matches[0];
      } else {
        const key = Array.isArray(value) && part === "[first]" ? 0 : checkKey(part);
        if (value === null || typeof value !== "object" || Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(String(key)) || !own(value, key)) return MISSING;
        value = value[key];
      }
    }
    return value;
  }
  const prefix = (left, right) => left.length <= right.length && left.every((part, index) => String(part) === String(right[index]));
  const matchesShape = (shape, path) => shape.length === path.length && shape.every((part, index) => typeof part === "number" ? /^(?:0|[1-9]\d*)$/.test(String(path[index])) : part === String(path[index]));
  function targetField(endpoint, mapping) {
    return endpoint.request.find(field => field.location === mapping.location && matchesShape(field.path, mapping.path));
  }
  function put(body, value, path, fields) {
    if (!path.length) return structuredClone(value);
    function visit(container, index) {
      const parentPath = path.slice(0, index);
      const schema = fields.find(field => matchesShape(field.path, parentPath));
      const isArray = Array.isArray(container) || schema?.type === "array" || (!schema?.type && /^(?:0|[1-9]\d*)$/.test(String(path[index])));
      if (container === undefined) container = isArray ? [] : Object.create(null);
      const key = checkKey(path[index]);
      if (Array.isArray(container) && (!/^(?:0|[1-9]\d*)$/.test(String(key)) || Number(key) > 999)) throw Error("Array target index must be 0–999.");
      if (index === path.length - 1) container[key] = structuredClone(value);
      else container[key] = visit(own(container, key) ? container[key] : undefined, index + 1);
      return container;
    }
    return visit(body, 0);
  }
  function typeValid(value, type, nullable) {
    if (!type || value === null && nullable) return true;
    const types = Array.isArray(type) ? type : [type];
    return types.some(item => item === "null" ? value === null :
      item === "integer" ? Number.isInteger(value) :
      item === "array" ? Array.isArray(value) :
      item === "object" ? record(value) : value !== null && typeof value === item);
  }
  function validateMappings(mappings) {
    for (const [index, one] of mappings.entries()) {
      if (one.kind === "omit") continue;
      for (const two of mappings.slice(index + 1)) {
        if (one.location !== two.location || two.kind === "omit") continue;
        const header = one.location === "header" && String(one.path[0]).toLowerCase() === String(two.path[0]).toLowerCase();
        if (header || prefix(one.path, two.path) || prefix(two.path, one.path)) throw Error("Overlapping request mappings. Use a parent field or its children.");
      }
    }
  }
  function chain(flow) {
    const byId = new Map(flow.nodes.map(node => [node.id, node]));
    const next = new Map(), previous = new Set();
    for (const {from, to} of flow.links) {
      if (!byId.has(from) || !byId.has(to) || from === to || next.has(from) || previous.has(to)) throw Error("Each node can have only one incoming and one outgoing connection.");
      next.set(from, to);
      previous.add(to);
    }
    const starts = flow.nodes.filter(node => !previous.has(node.id));
    if (starts.length !== 1) throw Error("Connect every node into one chain with a single start.");
    const path = [];
    const seen = new Set();
    for (let node = starts[0]; node; node = byId.get(next.get(node.id))) {
      if (seen.has(node.id)) throw Error("Cycles are unsupported.");
      seen.add(node.id);
      path.push(node);
    }
    if (path.length !== flow.nodes.length) throw Error("Some nodes are disconnected or form a cycle.");
    return path;
  }
  function preceding(flow, target) {
    const seen = new Set([target]);
    const result = [];
    let node = target;
    while ((node = flow.links.find(link => link.to === node)?.from) && !seen.has(node)) {
      seen.add(node);
      result.unshift(flow.nodes.find(item => item.id === node));
    }
    return result.filter(Boolean);
  }
  function lookup(mapping, responses, env, credentials, preview) {
    if (mapping.kind === "manual") return mapping.value;
    if (mapping.kind === "env" && own(env.variables, mapping.key)) return env.variables[mapping.key];
    if (mapping.kind === "secret" && own(credentials, mapping.key)) return credentials[mapping.key];
    if (mapping.kind === "response") {
      if (!responses.has(mapping.source) && preview) return "{response " + pointer(mapping.sourcePath) + "}";
      const response = responses.get(mapping.source);
      if (response?.hasJson) return read(response.json, mapping.sourcePath);
    }
    if (preview) return "{"+ mapping.kind + " " + (mapping.key || "") + "}";
    return MISSING;
  }
  function encodeSegment(value) {
    const string = String(value);
    if ([".", ".."].includes(string)) throw Error("Dot segments cannot be mapped into a URL path.");
    return encodeURIComponent(string).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  }
  function request(node, endpoint, env, credentials, responses, preview = false) {
    validateMappings(node.mappings);
    const base = env.bases[node.doc];
    const address = APIFlow.url(base || (preview ? "https://api.example.invalid" : ""));
    const headers = new Headers(env.headers);
    const auth = env.auth?.[node.doc];
    if (auth) {
      const value = own(credentials, auth.key) ? credentials[auth.key] : undefined;
      if (value === undefined && !preview) throw Object.assign(Error("The API authentication secret is missing."), {missingInput: true});
      const input = value ?? "[REDACTED]";
      if (auth.kind === "api-key") headers.set(auth.header, input);
      if (auth.kind === "bearer") headers.set("authorization", "Bearer " + input);
      if (auth.kind === "basic") {
        const base64 = btoa(Array.from(new TextEncoder().encode(input), char => String.fromCharCode(char)).join(""));
        headers.set("authorization", "Basic " + base64);
      }
    }
    const query = new URLSearchParams();
    const params = Object.create(null);
    let body;
    const mapped = [];
    const warnings = [];
    const bodyFields = endpoint.request.filter(field => field.location === "body");
    const errors = [];
    const unavailable = [];
    for (const mapping of node.mappings) {
      if (mapping.kind === "omit") continue;
      const label = mapping.location + pointer(mapping.path);
      let value;
      try { value = lookup(mapping, responses, env, credentials, preview); } catch (error) { unavailable.push(label + ": " + error.message); continue; }
      if (value === MISSING || value === undefined) {
        unavailable.push(label + ": the mapped input is unavailable.");
        continue;
      }
      const field = targetField(endpoint, mapping);
      const unresolved = preview && mapping.kind !== "manual" && mapping.kind !== "env";
      if (!unresolved && field && (!typeValid(value, field.type, field.nullable) || field.enum && !field.enum.some(item => pretty(item) === pretty(value)))) {
        const message = label + ": value does not match the documented type or enum.";
        if (!node.allowInvalid && !preview) errors.push(message);
        else warnings.push(message);
      }
      if (mapping.prefix) value = "Bearer " + String(value);
      const [name] = mapping.path;
      if (mapping.location === "body") body = put(body, value, mapping.path, bodyFields);
      if (mapping.location === "header") headers.set(name, Array.isArray(value) ? value.join(",") : String(value));
      if (mapping.location === "path") {
        if (value === null || typeof value === "object" && !Array.isArray(value) || value === "" || Array.isArray(value) && (!value.length || value.some(item => item === null || typeof item === "object"))) errors.push(label + ": path values must be nonempty scalars or scalar arrays.");
        else params[name] = value;
      }
      if (mapping.location === "query") {
        if (Array.isArray(value) && field?.explode) value.forEach(item => query.append(name, record(item) || Array.isArray(item) ? JSON.stringify(item) : String(item)));
        else query.set(name, Array.isArray(value) ? value.join(",") : record(value) ? JSON.stringify(value) : String(value));
      }
      mapped.push({target: label, source: mapping.kind, value: mapping.kind === "secret" || sensitivePath(mapping.path) ? "[REDACTED]" : value});
    }
    if (unavailable.length) throw Object.assign(Error(unavailable.join(" ")), {missingInput: true, mappings: mapped, warnings});
    for (const field of endpoint.request) {
      if (!field.required || field.location === "path") continue;
      const name = field.path[0];
      const parentPath = field.path.slice(0, -1);
      const parent = read(body, parentPath);
      const value = field.location === "body" ? read(body, field.path) : field.location === "header" ? headers.get(name) ?? MISSING : query.has(name) ? query.get(name) : MISSING;
      if (value === MISSING && (field.location !== "body" || parent !== MISSING && parent != null)) warnings.push("Required field missing: " + field.location + pointer(field.path));
    }
    if (endpoint.bodyRequired && body === undefined) warnings.push("The endpoint requires a request body.");
    if (warnings.some(message => message.startsWith("Required") || message.startsWith("The endpoint requires")) && !node.allowInvalid && !preview) errors.push("Required inputs are missing. Enable negative testing to send an incomplete request.");
    if (["GET", "HEAD"].includes(endpoint.method) && body !== undefined) errors.push(endpoint.method + " requests cannot carry a body.");
    const path = endpoint.path.replace(/\{([^{}]+)\}/g, (_, name) => {
      if (own(params, name)) return Array.isArray(params[name]) ? params[name].map(encodeSegment).join(",") : encodeSegment(params[name]);
      errors.push("Missing path parameter: " + name);
      return encodeSegment("{" + name + "}");
    });
    if (errors.length && !preview) throw Object.assign(Error(errors.join(" ")), {mappings: mapped, warnings});
    if (body !== undefined && !headers.has("content-type")) headers.set("content-type", endpoint.contentType || "application/json");
    address.pathname = address.pathname.replace(/\/$/, "") + path;
    address.search = query.toString();
    return {url: address.href, headers: Object.fromEntries(headers), body, mapped, warnings: [...warnings, ...errors]};
  }
  return {MISSING, sensitive, sensitivePath, pointer, parsePath, read, preceding, chain, validateMappings, targetField, request, typeValid};
})());
