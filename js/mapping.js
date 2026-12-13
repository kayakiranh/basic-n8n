"use strict";
Object.assign(APIFlow, (() => {
  const {own, record, checkKey, pretty} = APIFlow;
  const MISSING = Symbol("missing");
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
  // The start-node editor uses the same mapping representation as the runner.
  function manualRequestData(node, endpoint) {
    const data = {path:Object.create(null),query:Object.create(null),header:Object.create(null)};
    const fields = APIFlow.mergeFields(endpoint.request.filter(field => field.location === "body"),node.requestExample || []);
    for (const mapping of node.mappings) {
      if (mapping.kind !== "manual") continue;
      if (mapping.location === "body") data.body = put(data.body,mapping.value,mapping.path,fields);
      else data[mapping.location][mapping.path[0]] = mapping.prefix ? "Bearer " + String(mapping.value) : mapping.value;
    }
    return data;
  }
  function requestTemplate(endpoint, examples = []) {
    const fields = APIFlow.mergeFields(endpoint.request,examples);
    const data = {path:Object.create(null),query:Object.create(null),header:Object.create(null)};
    const valueFor = fieldValue;
    const bodyFields = fields.filter(field => field.location === "body");
    for (const field of fields) {
      if (field.unsupported || field.format === "binary") continue;
      if (field.location !== "body") data[field.location][field.path[0]] = valueFor(field);
      else if (!bodyFields.some(other => other.path.length > field.path.length && prefix(field.path,other.path))) {
        try { data.body = put(data.body,valueFor(field),field.path,bodyFields); } catch { /* Conflicting alternatives require manual input. */ }
      }
    }
    return data;
  }
  // These are design-time examples only. The executor never uses them as response values.
  function responseTemplate(endpoint,variant) {
    if (!variant || variant.noBody || variant.undocumented || variant.rawOnly || !variant.fields.length) return undefined;
    return requestTemplate({request:variant.fields.map(field=>({...field,location:"body"}))}).body;
  }
  function responsePreview(endpoint,variant) {
    const value = responseTemplate(endpoint,variant);
    if (value === undefined) return undefined;
    if (!endpoint.soap) return pretty(value);
    if (!endpoint.soap.responseRoot) return undefined;
    return APIFlow.encodeSoap({...endpoint,request:variant.fields,soap:{...endpoint.soap,requestRoot:endpoint.soap.responseRoot}},value,new Headers(),true);
  }
  function manualRequestMappings(data, endpoint, requestExample = []) {
    const mappings = [];
    const add = (location,path,value) => mappings.push(APIFlow.normalizeMapping({location,path,kind:"manual",prefix:false,value}));
    for (const location of ["path","query","header"]) {
      if (!record(data[location])) throw Error(location + " values must be a JSON object.");
      for (const [name,value] of Object.entries(data[location])) add(location,[name],value);
    }
    // Keep array indices editable as individual mappings; empty containers retain their shape.
    function body(value,path) {
      if ((record(value) || Array.isArray(value)) && Object.keys(value).length) {
        for (const [key,child] of Object.entries(value)) body(child,[...path,key]);
      } else add("body",path,value);
    }
    const parameterCount = mappings.length;
    if (own(data,"body")) {
      body(data.body,[]);
      // Unknown numeric object keys and large objects must retain their exact JSON shape.
      let matches = false;
      if (mappings.length <= 180) {
        try { matches = pretty(manualRequestData({mappings,requestExample},endpoint).body) === pretty(data.body); } catch { /* Use a whole-body mapping. */ }
      }
      if (!matches) {
        mappings.splice(parameterCount);
        add("body",[],data.body);
      }
    }
    if (mappings.length > 180) throw Error("A node can have at most 180 mappings.");
    validateMappings(mappings);
    return mappings;
  }
  function fieldValue(field) {
    if (own(field,"example") && field.example !== null && typeValid(field.example,field.type,field.nullable)) return structuredClone(field.example);
    if (field.enum?.length) return structuredClone(field.enum[0]);
    const type = Array.isArray(field.type) ? field.type.find(type => type !== "null") : field.type;
    return type === "integer" || type === "number" ? 0 : type === "boolean" ? false : type === "object" ? {} : type === "array" ? [] : type === "null" ? null : "";
  }
  function typeValid(value, type, nullable) {
    if (!type || value === null && nullable) return true;
    const types = Array.isArray(type) ? type : [type];
    return types.some(item => item === "null" ? value === null :
      item === "integer" ? Number.isInteger(value) :
      item === "array" ? Array.isArray(value) :
      item === "object" ? record(value) : value !== null && typeof value === item);
  }
  function upsertMapping(mappings,clean) {
    const next = [];
    for (const old of mappings) {
      if (old.location !== clean.location) { next.push(old); continue; }
      if (old.location === "header" && String(old.path[0]).toLowerCase() === String(clean.path[0]).toLowerCase() ||
          old.path.length === clean.path.length && prefix(old.path,clean.path)) continue;
      if (old.kind === "omit" || clean.kind === "omit") { next.push(old); continue; }
      if (prefix(old.path,clean.path)) {
        if (old.kind !== "manual") throw Error("Remove the parent response mapping before mapping one of its children.");
        // Split only the existing manual parent, retaining every sibling value.
        function split(value,path) {
          if (prefix(clean.path,path)) return;
          if (!prefix(path,clean.path)) {
            next.push(APIFlow.normalizeMapping({...old,path,value}));
            return;
          }
          if (record(value) || Array.isArray(value)) for (const [key,child] of Object.entries(value)) split(child,[...path,key]);
        }
        split(old.value,old.path);
      } else if (prefix(clean.path,old.path)) {
        throw Error("Remove existing child mappings before replacing their parent.");
      } else next.push(old);
    }
    next.push(clean);
    validateMappings(next);
    if (next.length > 180) throw Error("A node can have at most 180 mappings.");
    return next;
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
  const MAX_LINKS = 320;
  function executionOrder(flow, requireConnected = false) {
    const byId = new Map(flow.nodes.map(node => [node.id,node]));
    if (byId.size !== flow.nodes.length) throw Error("Duplicate node IDs.");
    if (flow.links.length > MAX_LINKS) throw Error("A flow can contain at most "+MAX_LINKS+" connections.");
    const outgoing = new Map(flow.nodes.map(node => [node.id,[]]));
    const incoming = new Map(flow.nodes.map(node => [node.id,0]));
    const undirected = new Map(flow.nodes.map(node => [node.id,[]]));
    const edges = new Set();
    for (const {from,to} of flow.links) {
      const key = JSON.stringify([from,to]);
      if (!byId.has(from) || !byId.has(to) || from === to || edges.has(key)) throw Error("Invalid or duplicate flow connection.");
      edges.add(key);
      outgoing.get(from).push(to);
      incoming.set(to,incoming.get(to)+1);
      undirected.get(from).push(to);
      undirected.get(to).push(from);
    }
    const order = [], done = new Set();
    // Stable tie-breaking by canvas creation order; each operation executes once.
    while (order.length < flow.nodes.length) {
      const node = flow.nodes.find(node => !done.has(node.id) && incoming.get(node.id) === 0);
      if (!node) throw Error("Cycles are unsupported.");
      done.add(node.id);
      order.push(node);
      for (const target of outgoing.get(node.id)) incoming.set(target,incoming.get(target)-1);
    }
    if (requireConnected) {
      if (!order.length) throw Error("Add at least one node.");
      const seen = new Set([order[0].id]), pending = [order[0].id];
      while (pending.length) {
        for (const id of undirected.get(pending.pop())) if (!seen.has(id)) { seen.add(id); pending.push(id); }
      }
      if (seen.size !== order.length) throw Error("Connect every node into one workflow before running.");
    }
    return order;
  }
  function chain(flow) { return executionOrder(flow,true); }
  function preceding(flow,target) {
    const seen = new Set([target]), pending = [target];
    while (pending.length) {
      const current = pending.pop();
      for (const link of flow.links) if (link.to === current && !seen.has(link.from)) {
        seen.add(link.from);
        pending.push(link.from);
      }
    }
    seen.delete(target);
    return executionOrder(flow).filter(node => seen.has(node.id));
  }
  function canConnect(flow,from,to) {
    if (from === to || flow.links.length >= MAX_LINKS || !flow.nodes.some(node => node.id === from) || !flow.nodes.some(node => node.id === to)) return false;
    return !flow.links.some(link => link.from === from && link.to === to) && !preceding(flow,from).some(node => node.id === to);
  }
  function lookup(mapping, responses, preview) {
    if (mapping.kind === "manual") return mapping.value;
    if (mapping.kind === "response") {
      if (!responses.has(mapping.source) && preview) return mapping.sourceHeader
        ? "{response header " + mapping.sourceHeader + "}" : "{response " + pointer(mapping.sourcePath) + "}";
      const response = responses.get(mapping.source);
      if (mapping.sourceHeader) return own(response?.headers,mapping.sourceHeader) ? response.headers[mapping.sourceHeader] : MISSING;
      if (response?.hasJson) return read(response.json, mapping.sourcePath);
    }
    return MISSING;
  }
  function encodeSegment(value) {
    const string = String(value);
    if ([".", ".."].includes(string)) throw Error("Dot segments cannot be mapped into a URL path.");
    return encodeURIComponent(string).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  }
  function request(node, endpoint, responses, preview = false) {
    validateMappings(node.mappings);
    if (!endpoint.baseUrl) throw Error("The API definition does not provide a usable HTTP(S) server for this operation.");
    const rawSoap = node.soapRequestXml;
    if (rawSoap !== undefined && (!endpoint.soap || node.mappings.some(mapping => mapping.location === "body"))) throw Error("Saved SOAP XML cannot be combined with body mappings. Replace it explicitly in Configure Mapping.");
    const address = new URL(endpoint.baseUrl);
    const headers = new Headers();
    const query = new URLSearchParams(address.search);
    const params = Object.create(null);
    let body;
    const mapped = [];
    const warnings = [];
    const bodyFields = APIFlow.mergeFields(endpoint.request.filter(field => field.location === "body"),node.requestExample || []);
    const errors = [];
    const unavailable = [];
    for (const mapping of node.mappings) {
      if (mapping.kind === "omit") continue;
      const label = mapping.location + pointer(mapping.path);
      let value;
      try { value = lookup(mapping, responses, preview); } catch (error) { unavailable.push(label + ": " + error.message); continue; }
      if (value === MISSING || value === undefined) {
        unavailable.push(label + (mapping.sourceHeader ? ": response header " + mapping.sourceHeader + " is unavailable." : ": the mapped input is unavailable."));
        continue;
      }
      const field = targetField(endpoint, mapping);
      const unresolved = preview && mapping.kind === "response";
      if (!unresolved && field && !field.inferred && (!typeValid(value, field.type, field.nullable) || field.enum && !field.enum.some(item => pretty(item) === pretty(value)))) {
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
      mapped.push({target: label, source: mapping.kind, value});
    }
    if (unavailable.length) throw Object.assign(Error(unavailable.join(" ")), {missingInput: true, mappings: mapped, warnings});
    for (const field of endpoint.request) {
      if (!field.required || field.location === "path" || rawSoap !== undefined && field.location === "body") continue;
      const name = field.path[0];
      const parentPath = field.path.slice(0, -1);
      const parent = read(body, parentPath);
      const value = field.location === "body" ? read(body, field.path) : field.location === "header" ? headers.get(name) ?? MISSING : query.has(name) ? query.get(name) : MISSING;
      if (value === MISSING && (field.location !== "body" || parent !== MISSING && parent != null)) warnings.push("Required field missing: " + field.location + pointer(field.path));
    }
    if (endpoint.unsupportedBody && (body !== undefined || endpoint.bodyRequired)) errors.push("This request body media type is not supported. JSON or scalar form data is required.");
    if (endpoint.preferredResponseMedia && !headers.has("accept")) headers.set("Accept",endpoint.preferredResponseMedia);
    if (endpoint.bodyRequired && body === undefined && rawSoap === undefined) warnings.push("The endpoint requires a request body.");
    if (warnings.some(message => message.startsWith("Required") || message.startsWith("The endpoint requires")) && !node.allowInvalid && !preview) errors.push("Required inputs are missing. Enable negative testing to send an incomplete request.");
    if (["GET", "HEAD"].includes(endpoint.method) && body !== undefined) errors.push(endpoint.method + " requests cannot carry a body.");
    const path = endpoint.path.replace(/\{([^{}]+)\}/g, (_, name) => {
      if (own(params, name)) return Array.isArray(params[name]) ? params[name].map(encodeSegment).join(",") : encodeSegment(params[name]);
      errors.push("Missing path parameter: " + name);
      return encodeSegment("{" + name + "}");
    });
    if (errors.length && !preview) throw Object.assign(Error(errors.join(" ")), {mappings: mapped, warnings});
    if (rawSoap !== undefined) {
      body = APIFlow.normalizeSoapRequestXml(endpoint,rawSoap);
      APIFlow.soapHeaders(endpoint,headers);
    } else if (endpoint.soap) body = APIFlow.encodeSoap({...endpoint,request:bodyFields},body,headers);
    else {
      if (body !== undefined && APIFlow.isMultipart(endpoint.contentType)) {
        if (headers.has("content-type") && !preview) throw Error("Remove the manual Content-Type header for multipart requests; the browser generates the boundary.");
      } else if (body !== undefined && !headers.has("content-type")) headers.set("content-type", endpoint.contentType || "application/json");
      address.pathname = address.pathname.replace(/\/$/, "") + path;
    }
    address.search = query.toString();
    return {url: address.href, headers: Object.fromEntries(headers), body, mapped, warnings: [...warnings, ...errors]};
  }
  return {MISSING, pointer, parsePath, read, preceding, chain, executionOrder, canConnect, MAX_LINKS, validateMappings, targetField, request, typeValid, manualRequestData, requestTemplate, manualRequestMappings, fieldValue, upsertMapping, responseTemplate, responsePreview};
})());
