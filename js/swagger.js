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
  function exampleFields(value, actualIndices = false) {
    const fields = new Map();
    let visited = 0;
    function visit(part,path) {
      if (++visited > 2200 || fields.size >= 500 || path.length > 20) return;
      const type = Array.isArray(part) ? "array" : part === null ? "null" : typeof part;
      const key = JSON.stringify(path);
      const previous = fields.get(key);
      fields.set(key,{path,type:previous && previous.type !== type ? undefined : type,inferred:true,
        ...(!Array.isArray(part) && !record(part) ? {example:part} : {})});
      if (Array.isArray(part)) {
        for (const [index,item] of part.slice(0,30).entries()) visit(item,[...path,actualIndices ? index : 0]);
      } else if (record(part)) {
        for (const [name,value] of Object.entries(part)) visit(value,[...path,name]);
      }
    }
    if (value !== undefined) visit(value,[]);
    return [...fields.values()];
  }
  function mergeFields(fields, extra) {
    const result = new Map();
    for (const field of [...fields,...extra]) {
      const key = JSON.stringify([field.location || "",field.path.map(String)]);
      const known = result.get(key);
      if (!known) result.set(key,field);
      else if (!own(known,"example") && own(field,"example") && compatibleExample(known.type,field.example)) result.set(key,{...known,example:field.example});
    }
    return [...result.values()];
  }
  function compatibleExample(type,value) {
    if (!type || value === null) return true;
    const types = Array.isArray(type) ? type : [type];
    return types.some(t=>t === "object" ? record(value) : t === "array" ? Array.isArray(value) :
      t === "integer" ? Number.isInteger(value) : typeof value === t);
  }
  function mediaExamples(root,media,warnings) {
    const examples = [];
    if (own(media,"example")) examples.push(media.example);
    for (const raw of Object.values(media?.examples || {}).slice(0,20)) {
      const example = resolve(root,raw,warnings).value;
      if (own(example,"value")) examples.push(example.value);
    }
    return examples;
  }
  function fieldsFor(root,schema,warnings,mode,examples = []) {
    const documented = schemaFields(root,schema,warnings).expand(mode);
    const shape = documented.find(field=>!field.path.length);
    const valid = examples.filter(example=>example !== undefined && compatibleExample(shape?.type,example));
    if (valid.length !== examples.filter(example=>example !== undefined).length) warnings.add("An example conflicts with the declared response or request shape and was ignored.");
    const inferred = valid.flatMap(example=>exampleFields(example)).filter(field=>{
      // Examples supplement the schema; they cannot add children beneath scalar/array-incompatible paths.
      for (let i=0;i<field.path.length;i++) {
        const parent=documented.find(entry=>entry.path.length===i && entry.path.every((part,index)=>String(part)===String(field.path[index])));
        const part=field.path[i];
        if (parent?.type === "array" && typeof part !== "number" || parent?.type && !["array","object"].includes(parent.type) && !Array.isArray(parent.type)) return false;
      }
      return true;
    });
    return mergeFields(documented,inferred);
  }
  function schemaFields(root, schema, warnings) {
    const fields = new Map();
    let visits = 0;
    function visit(schema, path, required, seen, mode, depth = 0, alternative = false) {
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
      const declared = Array.isArray(value.type) && value.type.filter(type => type !== "null").length === 1
        ? value.type.find(type => type !== "null") : value.type;
      const type = declared || (value.properties || value.additionalProperties ? "object" : value.items ? "array" : "");
      const key = JSON.stringify(path);
      if (type || value.enum || !fields.has(key)) {
        const old = fields.get(key);
        fields.set(key, {path, type: alternative && old?.type && type && old.type !== type ? undefined : type || old?.type, enum: alternative ? old?.enum : value.enum || old?.enum, required: Boolean(!alternative && required || old?.required), nullable: Boolean(value.nullable || value["x-nullable"] || Array.isArray(value.type) && value.type.includes("null") || old?.nullable),
          ...(own(value,"example") ? {example:value.example} : own(value,"default") ? {example:value.default} : own(old,"example") ? {example:old.example} : {}),
          ...(value.format ? {format:value.format} : old?.format ? {format:old.format} : {}),
          ...(value.additionalProperties === true || record(value.additionalProperties) ? {dictionary:true} : {})});
      }
      if (Array.isArray(value.allOf)) {
        for (const part of value.allOf) visit(part, path, required, result.seen, mode, depth + 1, alternative);
      }
      for (const alternatives of [value.oneOf,value.anyOf]) {
        if (!Array.isArray(alternatives)) continue;
        for (const part of alternatives) visit(part,path,false,result.seen,mode,depth + 1,true);
      }
      const examples = [value.example,...(Array.isArray(value.examples) ? value.examples.slice(0,8) : [])].filter(example=>example !== undefined && compatibleExample(type,example));
      for (const field of examples.flatMap(example=>exampleFields(example))) {
        if (fields.size >= 1900) break;
        const examplePath = [...path,...field.path];
        const exampleKey = JSON.stringify(examplePath);
        if (!fields.has(exampleKey)) fields.set(exampleKey,{...field,path:examplePath});
        else if (!own(fields.get(exampleKey),"example") && own(field,"example")) fields.set(exampleKey,{...fields.get(exampleKey),example:field.example});
      }
      const requiredKeys = Array.isArray(value.required) ? value.required : [];
      for (const [name, property] of Object.entries(value.properties || {})) {
        const resolved = resolve(root, property, warnings, result.seen).value;
        if (mode === "request" && resolved?.readOnly || mode === "response" && resolved?.writeOnly) continue;
        visit(property, [...path, name], requiredKeys.includes(name), result.seen, mode, depth + 1, alternative);
      }
      if (record(value.items)) visit(value.items, [...path, 0], false, result.seen, mode, depth + 1, alternative);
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
  // Media ranges are legal OpenAPI content keys. The runner sends concrete JSON,
  // never a wildcard Content-Type header. Explicit non-JSON types remain unsupported.
  const jsonRange = value => /^(?:\*\/\*|application\/\*)(?:\s*;|$)/i.test(value);
  const jsonCompatible = value => isJson(value) || jsonRange(value);
  const jsonMedia = types => types.find(type => /^application\/json(?:\s*;|$)/i.test(type)) || types.find(isJson) || types.find(jsonRange);
  const concreteJson = type => jsonRange(type) ? "application/json" : type;
  const formMedia = types => types.find(type => /^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(type)) || types.find(type => /^multipart\/form-data(?:\s*;|$)/i.test(type));
  const isForm = type => Boolean(formMedia([type]));
  const isMultipart = type => /^multipart\/form-data(?:\s*;|$)/i.test(type);
  const requestMedia = types => jsonMedia(types) || formMedia(types);
  const declaredMedia = (local, global) => Array.isArray(local) && local.length ? local : Array.isArray(global) && global.length ? global : ["application/json"];
  function safePath(path) {
    if (typeof path !== "string" || path.length > 2048 || !path.startsWith("/") || /[?#\\\x00-\x20\x7f]/.test(path) || path.startsWith("//") || path.split("/").some(part => /^(?:\.|%2e){1,2}$/i.test(part))) throw Error("Unsupported endpoint path.");
    return path;
  }
  function serverOverride(value) {
    const url = documentUrl(value);
    if (url.search) throw Error("The server address must not contain query parameters.");
    return url.href;
  }
  function findEndpoint(index, node) {
    const item = index.get(node.doc)?.endpoints.find(item => item.method === node.method && (node.operation === undefined ? item.operation === undefined && item.path === node.path : item.operation === node.operation));
    return item && node.serverOverride ? {...item,baseUrl:serverOverride(node.serverOverride)} : item;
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
        const consumes = declaredMedia(operation.consumes,root.consumes);
        if (body?.content) {
          const types = Object.keys(body.content);
          const selectedType = requestMedia(types);
          contentType = selectedType ? concreteJson(selectedType) : "";
          bodyRequired = Boolean(body.required);
          if (!selectedType && types.length) {
            warnings.add("This operation has no supported JSON or form request media type; its body schema is inspection only.");
            const media = body.content[types[0]];
            request.push(...fieldsFor(root,media?.schema,warnings,"request",mediaExamples(root,media,warnings)).map(field=>({...field,location:"body",unsupported:true})));
          }
          if (selectedType) {
            const media = body.content[selectedType];
            request.push(...fieldsFor(root,media?.schema,warnings,"request",mediaExamples(root,media,warnings)).map(field => ({...field,location:"body"})));
            if (!request.length) request.push({path:[],location:"body",type:isForm(contentType) ? "object" : undefined,inferred:true});
          }
        }
        for (const param of params.values()) {
          if (v2 && param.in === "body") {
            const selectedType = requestMedia(consumes);
            contentType = selectedType ? concreteJson(selectedType) : "";
            bodyRequired = Boolean(param.required);
            if (!contentType) warnings.add("This operation has no supported JSON or form request media type; its body schema is inspection only.");
            request.push(...fieldsFor(root,param.schema,warnings,"request",[param.example]).map(field=>({...field,location:"body",...(!contentType ? {unsupported:true} : {})})));
            continue;
          }
          if (v2 && param.in === "formData") {
            contentType = formMedia(consumes) || "application/x-www-form-urlencoded";
            bodyRequired ||= Boolean(param.required);
            if (!request.some(field => field.location === "body" && !field.path.length)) request.push({location:"body",path:[],type:"object"});
            request.push({location:"body",path:[param.name],required:Boolean(param.required),type:param.type === "file" ? "string" : param.type,
              ...(param.type === "file" ? {format:"binary"} : {}),enum:param.enum,explode:param.collectionFormat === "multi",
              ...(own(param,"default") ? {example:param.default} : {})});
            continue;
          }
          if (!["path", "query", "header"].includes(param.in)) {
            warnings.add("Cookie parameters are not mapped by this MVP.");
            continue;
          }
          const shape = resolve(root, param.schema || param, warnings).value;
          if (param.style && !["form", "simple"].includes(param.style) || shape?.type === "object" || param.collectionFormat && !["csv", "multi"].includes(param.collectionFormat)) {
            warnings.add("Some parameter serialization styles need manual review.");
          }
          const items = shape?.type === "array" ? resolve(root,shape.items,warnings).value : undefined;
          let example = own(param,"example") ? param.example : own(shape,"example") ? shape.example : own(shape,"default") ? shape.default : undefined;
          if (items) {
            if (example !== undefined && !Array.isArray(example)) example = [example];
            if (example === undefined) example = [items.example ?? items.default ?? items.enum?.[0] ?? (["integer","number"].includes(items.type) ? 0 : items.type === "boolean" ? false : "")];
          }
          request.push({location:param.in,path:[param.name],required:param.in === "path" || Boolean(param.required),type:shape?.type,enum:shape?.enum,nullable:shape?.nullable,
            ...(example !== undefined ? {example} : {}),explode:param.explode ?? (v2 ? param.collectionFormat === "multi" : !param.style || param.style === "form")});
        }
        for (const match of path.matchAll(/\{([^{}]+)\}/g)) {
          if (!request.some(field => field.location === "path" && field.path[0] === match[1])) request.push({location: "path", path: [match[1]], required: true});
        }
        const responses = [];
        for (const [status, responseRef] of Object.entries(operation.responses || {})) {
          const response = resolve(root, responseRef, warnings).value;
          const variants = v2 && response ? declaredMedia(operation.produces,root.produces).map(type => [type, response.schema, [response.examples?.[type]]]) :
            Object.entries(response?.content || {}).map(([type, part]) => [type, part?.schema, mediaExamples(root,part,warnings)]);
          for (const [type, schema, examples] of variants.length ? variants : [["", undefined]]) {
            const fields = jsonCompatible(type) ? fieldsFor(root,schema,warnings,"response",examples) : [];
            responses.push({status,type,headers:Object.keys(response?.headers || {}),fields,
              noBody:status === "204" || status === "205" || status === "304" || method === "head" || /^1\d\d$/.test(status),
              undocumented:!schema && !(examples || []).some(example=>example !== undefined),
              rawOnly:Boolean(type && !jsonCompatible(type))});
          }
        }
        if (request.some(field => field.format === "binary" || field.type === "file")) warnings.add("Binary file upload fields are visible for inspection, but file upload is not supported.");
        fieldCount += request.length + responses.reduce((count, response) => count + response.fields.length, 0);
        if (fieldCount > 50000) throw Error("The document exceeds the expanded schema field limit.");
        if (endpoints.length >= 500) throw Error("A document can contain at most 500 endpoints.");
        let baseUrl;
        try { baseUrl = serverAddress(root, item, operation, source); }
        catch { warnings.add("Some operations have no usable HTTP(S) server. Check the API definition and its document URL."); }
        endpoints.push({
          baseUrl, path, method: method.toUpperCase(), request, responses, contentType, bodyRequired,
          unsupportedBody:request.some(field=>field.unsupported),
          preferredResponseMedia:(() => {
            const media = jsonMedia(responses.filter(response=>/^2(?:\d\d|XX)$/i.test(response.status)).map(response=>response.type));
            return media ? concreteJson(media) : undefined;
          })(),
          name: String(operation.summary || operation.operationId || path),
          search: [doc.name, method, path, operation.operationId, operation.summary, operation.description, operation.tags].join(" ").toLowerCase()
        });
      }
    }
    return {endpoints, warnings: [...warnings]};
  }
  return {own, record, pretty, id, checkKey, checkData, parse, documentUrl, isJson, isForm, isMultipart, safePath, inspect, findEndpoint, serverOverride, exampleFields, mergeFields};
})());
