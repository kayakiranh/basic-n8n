"use strict";
Object.assign(APIFlow, (() => {
  const {record, own, checkKey, documentUrl} = APIFlow;
  const WSDL = "http://schemas.xmlsoap.org/wsdl/";
  const XSD = "http://www.w3.org/2001/XMLSchema";
  const XSI = "http://www.w3.org/2001/XMLSchema-instance";
  const bindings = [
    {ns:"http://schemas.xmlsoap.org/wsdl/soap/", envelope:"http://schemas.xmlsoap.org/soap/envelope/", version:"1.1"},
    {ns:"http://schemas.xmlsoap.org/wsdl/soap12/", envelope:"http://www.w3.org/2003/05/soap-envelope", version:"1.2"}
  ];
  const children = (node, namespace, name) => [...(node?.children || [])].filter(child => child.namespaceURI === namespace && child.localName === name);
  const child = (node, namespace, name) => children(node, namespace, name)[0];
  const nameOf = node => node?.getAttribute("name");
  const xmlName = name => typeof name === "string" && /^[A-Za-z_][\w.-]*$/.test(name);
  const split = path => JSON.stringify(path.map(String));
  function xml(text) {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error("XML declarations for DTDs and entities are unsupported.");
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.documentElement?.localName === "parsererror" || doc.getElementsByTagNameNS("http://www.mozilla.org/newlayout/xml/parsererror.xml", "parsererror").length) throw Error("Invalid XML document.");
    return doc.documentElement;
  }
  function qname(node, attr, fallback = "") {
    const value = node?.getAttribute(attr);
    if (!value) return undefined;
    const parts = value.split(":");
    const local = parts.at(-1);
    const ns = parts.length === 2 ? node.lookupNamespaceURI(parts[0]) : node.lookupNamespaceURI(null) || fallback;
    if (parts.length > 2 || !xmlName(local) || ns == null) return undefined;
    checkKey(local);
    return {local, ns};
  }
  const key = name => name && JSON.stringify([name.ns,name.local]);
  const typeMap = new Map([
    ...["integer","int","long","short","byte","nonNegativeInteger","positiveInteger","unsignedInt","unsignedShort","unsignedByte","unsignedLong","negativeInteger","nonPositiveInteger"].map(type => [type,"integer"]),
    ...["decimal","float","double"].map(type => [type,"number"]), ["boolean","boolean"]
  ]);
  function bodyFields(shape, globals, types, groups, warnings) {
    const fields = new Map();
    let visits = 0;
    const owner = node => {
      while (node && (node.namespaceURI !== XSD || node.localName !== "schema")) node = node.parentElement;
      return node;
    };
    const namespace = node => owner(node)?.getAttribute("targetNamespace") || "";
    function reference(node,attr,table) {
      const name = qname(node,attr,namespace(node));
      if (name && name.ns !== XSD && !table.has(key(name)) && !node.getAttribute(attr)?.includes(":")) return {local:name.local,ns:namespace(node)};
      return name;
    }
    function convert(value,type) {
      if (type === "boolean" && /^(true|false|1|0)$/.test(value)) return ["true","1"].includes(value);
      if (["integer","number"].includes(type) && value.trim() && Number.isFinite(Number(value))) return Number(value);
      return value;
    }
    function scalar(name,inline,seen = new Set()) {
      if (name?.ns === XSD) return {type:typeMap.get(name.local) || (name.local === "anyType" ? undefined : "string")};
      const simple = inline || types.get(key(name));
      if (!simple || simple.localName !== "simpleType" || seen.has(simple)) return {};
      seen.add(simple);
      const restriction = child(simple,XSD,"restriction");
      if (!restriction) return {type:"string"};
      const base = scalar(reference(restriction,"base",types),child(restriction,XSD,"simpleType"),seen);
      const values = children(restriction,XSD,"enumeration").map(node => convert(node.getAttribute("value"),base.type));
      return {...base,type:base.type || "string",...(values.length ? {enum:values} : {})};
    }
    function add(path,meta) {
      const id = split(path), old = fields.get(id);
      fields.set(id,{...old,...meta,path,location:"body",required:Boolean(old?.required || meta.required)});
    }
    const repeated = node => ![null,"1","0"].includes(node.getAttribute("maxOccurs"));
    function walk(group,path,required,ancestors,many = false) {
      if (!group || ++visits > 3500 || ancestors.has(group) || ancestors.size > 40) return;
      const next = new Set([...ancestors,group]);
      const mandatory = required && group.getAttribute("minOccurs") !== "0" && group.localName !== "choice";
      many ||= repeated(group);
      if (group.localName === "group" && group.hasAttribute("ref")) {
        const target = groups.get(key(reference(group,"ref",groups)));
        if (target) walk(target,path,mandatory,next,many);
        else warnings.add("A SOAP model group reference could not be resolved.");
        return;
      }
      for (const field of group.children) {
        if (field.namespaceURI !== XSD || field.getAttribute("maxOccurs") === "0") continue;
        if (["sequence","all","choice","group"].includes(field.localName)) { walk(field,path,mandatory,next,many); continue; }
        if (field.localName !== "element") continue;
        const ref = reference(field,"ref",globals), referenced = globals.get(key(ref));
        const name = nameOf(field) || ref?.local;
        if (!xmlName(name)) continue;
        checkKey(name);
        const qualified = field.getAttribute("form") || owner(field)?.getAttribute("elementFormDefault");
        const ns = ref?.ns ?? (qualified === "qualified" ? namespace(field) : "");
        if (ref && !referenced) warnings.add("A SOAP element reference could not be resolved.");
        visit(referenced || field,[...path,name],ns,mandatory && field.getAttribute("minOccurs") !== "0",many || repeated(field),next);
      }
    }
    function expand(complex,path,ancestors) {
      if (ancestors.has(complex)) { warnings.add("A recursive SOAP schema was truncated."); return; }
      const next = new Set([...ancestors,complex]);
      const content = child(complex,XSD,"complexContent");
      const derivation = child(content,XSD,"extension") || child(content,XSD,"restriction");
      if (derivation?.localName === "extension") {
        const base = types.get(key(reference(derivation,"base",types)));
        if (base?.localName === "complexType") expand(base,path,next);
        else warnings.add("A SOAP base type could not be resolved.");
      }
      for (const group of (derivation || complex).children) {
        if (group.namespaceURI === XSD && ["sequence","all","choice","group"].includes(group.localName)) walk(group,path,true,next);
      }
    }
    function visit(element,path,ns,required,many,ancestors) {
      if (++visits > 3500 || path.length > 28 || fields.size >= 1500) { warnings.add("Some nested SOAP fields were omitted."); return; }
      const name = reference(element,"type",types), named = types.get(key(name));
      const complex = child(element,XSD,"complexType") || (named?.localName === "complexType" ? named : undefined);
      const simpleContent = child(complex,XSD,"simpleContent");
      const base = child(simpleContent,XSD,"extension") || child(simpleContent,XSD,"restriction");
      const meta = base ? scalar(reference(base,"base",types)) : scalar(name,child(element,XSD,"simpleType"));
      if (many) { add(path,{type:"array",required,namespace:ns}); path = [...path,0]; required = false; }
      const raw = element.getAttribute("fixed") ?? element.getAttribute("default");
      add(path,{...meta,type:complex && !simpleContent ? "object" : meta.type || (name && !named ? undefined : "string"),required,namespace:ns,
        nullable:["true","1"].includes(element.getAttribute("nillable")),...(raw !== null ? {example:convert(raw,meta.type)} : {})});
      if (complex && !simpleContent) expand(complex,path,ancestors);
      if (complex && complex.getElementsByTagNameNS(XSD,"attribute").length) warnings.add("XML attributes require manual review; the mapping model supports element values.");
      if (!complex && name && name.ns !== XSD && !named) warnings.add("A SOAP type reference could not be resolved.");
    }
    if (shape) visit(shape,[],namespace(shape),false,false,new Set());
    return [...fields.values()];
  }
  // Inline accessible same-origin XSD dependencies so exported flows remain self-contained.
  async function expandSoapSchemas(text, source, maximum, signal, mode = APIFlow.getTransportMode()) {
    const root = xml(text);
    if (root.namespaceURI !== WSDL || root.localName !== "definitions") return text;
    const container = child(root,WSDL,"types");
    if (!container) return text;
    const origin = new URL(source).origin;
    const seen = new Set(), cached = new Map(), resolved = [];
    let bytes = new TextEncoder().encode(text).length;
    async function visit(schema,url,depth) {
      if (depth > 8 || signal.aborted) return;
      for (const link of [...schema.children]) {
        if (link.namespaceURI !== XSD || !["import","include"].includes(link.localName)) continue;
        const location = link.getAttribute("schemaLocation");
        if (!location) continue;
        let address;
        try { address = documentUrl(new URL(location,url).href); } catch { continue; }
        if (address.origin !== origin) continue;
        const expected = link.localName === "include" ? schema.getAttribute("targetNamespace") || "" : link.getAttribute("namespace") || "";
        const id = JSON.stringify([address.href,expected]);
        if (seen.has(id)) continue;
        if (seen.size >= 24 || bytes >= maximum) return;
        seen.add(id);
        try {
          let importedText = cached.get(address.href);
          if (importedText === undefined) {
            const response = await APIFlow.transportFetch(address,{signal,credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer"},maximum-bytes,mode);
            if (!response.ok) continue;
            const body = await APIFlow.bodyText(response,maximum-bytes);
            if (body.truncated) continue;
            importedText = body.text;
            bytes += body.bytes;
            cached.set(address.href,importedText);
          }
          const imported = xml(importedText);
          if (imported.namespaceURI !== XSD || imported.localName !== "schema") continue;
          const actual = imported.getAttribute("targetNamespace") || "";
          if (actual !== expected && !(link.localName === "include" && !actual)) continue;
          if (!actual && expected) imported.setAttribute("targetNamespace",expected);
          await visit(imported,address.href,depth+1);
          resolved.push(id);
          container.append(root.ownerDocument.importNode(imported,true));
          link.remove();
        } catch { /* Keep the unresolved declaration so import notes remain visible. */ }
      }
    }
    for (const schema of children(container,XSD,"schema")) await visit(schema,source,0);
    if (!resolved.length) return text;
    const expanded = new XMLSerializer().serializeToString(root);
    return new TextEncoder().encode(expanded).length <= maximum ? expanded : text;
  }
  function inspectSoap(doc) {
    const root = xml(doc.wsdl);
    if (root.namespaceURI !== WSDL || root.localName !== "definitions") throw Error("Expected a WSDL 1.1 SOAP document.");
    const target = root.getAttribute("targetNamespace") || "";
    const warnings = new Set();
    const endpoints = [];
    const globals = new Map(), types = new Map(), groups = new Map();
    const firstTypes = child(root,WSDL,"types");
    for (const schema of children(firstTypes,XSD,"schema")) {
      const ns = schema.getAttribute("targetNamespace") || "";
      for (const element of children(schema,XSD,"element")) globals.set(key({ns,local:nameOf(element)}),element);
      for (const kind of ["complexType","simpleType"]) for (const type of children(schema,XSD,kind)) types.set(key({ns,local:nameOf(type)}),type);
      for (const group of children(schema,XSD,"group")) groups.set(key({ns,local:nameOf(group)}),group);
      if (child(schema,XSD,"import") || child(schema,XSD,"include")) warnings.add("External schemas are skipped. Use a single WSDL with inline schemas when possible.");
    }
    if (child(root,WSDL,"import")) warnings.add("External WSDL imports are skipped. Use a single WSDL with inline definitions.");
    const table = name => new Map(children(root,WSDL,name).map(node => [key({ns:target,local:nameOf(node)}),node]));
    const messages = table("message"), portTypes = table("portType"), bindingMap = table("binding");
    const operationKeys = new Set();
    for (const service of children(root,WSDL,"service")) for (const port of children(service,WSDL,"port")) {
      const transport = bindings.find(item => child(port,item.ns,"address"));
      if (!transport) continue;
      const binding = bindingMap.get(key(qname(port,"binding",target)));
      const definition = child(binding,transport.ns,"binding");
      const portType = portTypes.get(key(qname(binding,"type",target)));
      if (!definition || !portType) continue;
      let address;
      try {
        const location = child(port,transport.ns,"address").getAttribute("location");
        if (!location?.trim()) throw Error("Missing SOAP address.");
        address = documentUrl(new URL(location,doc.sourceUrl).href);
        if (address.pathname.length > 2048) throw Error("SOAP address is too long.");
      } catch { warnings.add("A SOAP port has no usable HTTP(S) address."); continue; }
      const portOperations = new Map(children(portType,WSDL,"operation").map(node => [nameOf(node),node]));
      for (const bound of children(binding,WSDL,"operation")) {
        const name = nameOf(bound);
        const operation = portOperations.get(name);
        const soapOperation = child(bound,transport.ns,"operation");
        const style = soapOperation?.getAttribute("style") || definition.getAttribute("style") || "document";
        const input = child(bound,WSDL,"input"), output = child(bound,WSDL,"output");
        const inputBody = child(input,transport.ns,"body"), outputBody = child(output,transport.ns,"body");
        if (!operation || style !== "document" || inputBody?.getAttribute("use") !== "literal" ||
            outputBody && outputBody.getAttribute("use") !== "literal") {
          warnings.add("Only document/literal SOAP operations are supported.");
          continue;
        }
        function payload(direction, body) {
          const message = messages.get(key(qname(child(operation,WSDL,direction),"message",target)));
          const parts = children(message,WSDL,"part");
          const names = body?.getAttribute("parts")?.trim().split(/\s+/);
          const chosen = names?.length ? parts.filter(part => names.includes(nameOf(part))) : parts;
          return chosen.length === 1 ? qname(chosen[0],"element",target) : undefined;
        }
        const requestRoot = payload("input",inputBody), responseRoot = payload("output",outputBody);
        if (!requestRoot) { warnings.add("Operations must declare a single request body element."); continue; }
        const action = soapOperation?.getAttribute("soapAction") || "";
        if (/["\r\n]/.test(action)) { warnings.add("A SOAP operation has an invalid action."); continue; }
        const operationKey = JSON.stringify([nameOf(service),nameOf(port),name]);
        if (operationKey.length > 1000 || operationKeys.has(operationKey) || endpoints.length >= 500) throw Error("Duplicate or excessive SOAP operations.");
        operationKeys.add(operationKey);
        const request = bodyFields(globals.get(key(requestRoot)),globals,types,groups,warnings);
        const fields = bodyFields(globals.get(key(responseRoot)),globals,types,groups,warnings);
        const requestSchemaUnavailable = !request.length;
        const responseSchemaUnavailable = Boolean(responseRoot && !fields.length);
        if (requestSchemaUnavailable) {
          warnings.add("Some SOAP request schemas are unavailable. Update the WSDL to resolve its XSD includes, or add a request XML example.");
          request.push({path:[],location:"body",type:"object",namespace:requestRoot.ns,inferred:true});
        }
        if (responseSchemaUnavailable) {
          warnings.add("Some SOAP response schemas are unavailable. Update the WSDL to resolve its XSD includes, or add a response XML example.");
          fields.push({path:[],location:"body",type:"object",namespace:responseRoot.ns,inferred:true});
        }
        endpoints.push({method:"POST",path:address.pathname,baseUrl:address.href,name,operation:operationKey,
          request,requestSchemaUnavailable,responses:[{status:"SOAP",type:"XML",fields,noBody:!responseRoot,
            undocumented:responseSchemaUnavailable}],bodyRequired:request.some(field => field.required && field.path.length === 1),
          search:[doc.name,"SOAP",name,address.pathname,nameOf(port)].join(" ").toLowerCase(),
          soap:{...transport,action,requestRoot,responseRoot,expectsResponse:Boolean(child(operation,WSDL,"output"))}});
      }
    }
    if (!endpoints.length) throw Error("No supported document/literal SOAP operations in this WSDL.");
    return {endpoints,name:nameOf(root) || nameOf(child(root,WSDL,"service")),warnings:[...warnings]};
  }
  function soapHeaders(endpoint,headers) {
    const soap = endpoint.soap;
    if (soap.version === "1.1") {
      if (!headers.has("content-type")) headers.set("Content-Type","text/xml; charset=utf-8");
      if (!headers.has("soapaction")) headers.set("SOAPAction",'"' + soap.action + '"');
    } else if (!headers.has("content-type")) {
      headers.set("Content-Type",'application/soap+xml; charset=utf-8' + (soap.action ? '; action="' + soap.action + '"' : ""));
    }
  }
  function normalizeSoapRequestXml(endpoint,text) {
    if (!endpoint?.soap || typeof text !== "string" || !text.trim()) throw Error("Enter a SOAP XML request.");
    if (new TextEncoder().encode(text).length > APIFlow.limits.request) throw Error("SOAP XML request exceeds the request size limit.");
    const raw = text.trim().replace(/^\uFEFF/,"");
    const root = xml(raw);
    const transport = bindings.find(item => root.namespaceURI === item.envelope && root.localName === "Envelope");
    let payload = root;
    if (transport) {
      if (transport.envelope !== endpoint.soap.envelope) throw Error("SOAP envelope version does not match the WSDL binding.");
      const bodies = children(root,transport.envelope,"Body"), headers = children(root,transport.envelope,"Header");
      if (bodies.length !== 1 || bodies[0].children.length !== 1 || headers.length > 1 ||
        [...root.children].some(node => node !== bodies[0] && node !== headers[0]) ||
        headers.length && root.children[0] !== headers[0]) throw Error("SOAP Envelope must contain one Body with one request element and at most one preceding Header.");
      payload = bodies[0].firstElementChild;
    }
    const expected = endpoint.soap.requestRoot;
    if (!payload || payload.localName !== expected.local || (payload.namespaceURI || "") !== expected.ns) throw Error("Expected WSDL request element "+expected.local+" in namespace "+(expected.ns || "(none)")+".");
    if (transport) return raw;
    const wrapped = '<s:Envelope xmlns:s="'+endpoint.soap.envelope+'" xmlns:xsi="'+XSI+'">\n  <s:Body>\n    '+
      new XMLSerializer().serializeToString(payload)+'\n  </s:Body>\n</s:Envelope>';
    if (new TextEncoder().encode(wrapped).length > APIFlow.limits.request) throw Error("SOAP XML request exceeds the request size limit.");
    return wrapped;
  }
  function encodeSoap(endpoint, data, headers, formatted = false) {
    const soap = endpoint.soap;
    const {local,ns} = soap.requestRoot;
    const escape = value => String(value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"})[char]);
    const fieldMap = new Map(endpoint.request.map(field => [split(field.path),field]));
    const indent = depth => formatted ? "  ".repeat(depth) : "";
    const newline = formatted ? "\n" : "";
    function element(name, value, path, namespace, depth = 2, inherited = null) {
      if (!xmlName(name)) throw Error("Invalid XML element name in SOAP mapping.");
      const field = fieldMap.get(split(path));
      const childNamespace = field?.namespace ?? namespace;
      if (Array.isArray(value)) return value.map(item => element(name,item,[...path,0],childNamespace,depth,inherited)).join(newline);
      const opening = indent(depth) + "<" + name + (inherited !== childNamespace ? ' xmlns="' + escape(childNamespace) + '"' : "");
      if (value === null) return opening + ' xsi:nil="true"/>';
      const fields = Object.entries(value && typeof value === "object" ? value : {});
      const order = new Map(endpoint.request.filter(field => field.path.length === path.length + 1 &&
        field.path.slice(0,-1).every((part,index) => part === path[index])).map((field,index) => [field.path.at(-1),index]));
      fields.sort(([a],[b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
      const content = record(value) ? fields.map(([key,item]) => element(key,item,[...path,key],childNamespace,depth+1,childNamespace)).filter(Boolean).join(newline) :
        value === undefined ? "" : escape(value);
      return opening + ">" + (record(value) && content && formatted ? newline+content+newline+indent(depth) : content) + "</" + name + ">";
    }
    if (Array.isArray(data)) throw Error("A SOAP body must have a single document element.");
    soapHeaders(endpoint,headers);
    return '<s:Envelope xmlns:s="' + soap.envelope + '" xmlns:xsi="' + XSI + '">' + newline +
      indent(1)+'<s:Body>'+newline+element(local,data,[],ns)+newline+indent(1)+'</s:Body>'+newline+'</s:Envelope>';
  }
  function soapExampleFields(endpoint, text, request) {
    const root = xml(text);
    const envelope = bindings.find(item => root.namespaceURI === item.envelope && root.localName === "Envelope");
    const body = envelope ? child(root,envelope.envelope,"Body") : undefined;
    const payload = envelope ? body?.firstElementChild : root;
    if (!payload || body?.children.length > 1 || envelope && payload.namespaceURI === envelope.envelope && payload.localName === "Fault") {
      throw Error("Use one SOAP body payload or a SOAP envelope containing one payload.");
    }
    const expected = request ? endpoint?.soap?.requestRoot : endpoint?.soap?.responseRoot;
    if (expected && (payload.localName !== expected.local || (payload.namespaceURI || "") !== expected.ns)) {
      throw Error("The sample must use the WSDL body element " + expected.local + ".");
    }
    const fields = new Map();
    let visited = 0;
    function visit(node,path) {
      if (++visited > 2200 || fields.size >= 500 || path.length > 20) return;
      const namespace = node.namespaceURI || "";
      const nil = ["true","1"].includes(node.getAttributeNS(XSI,"nil"));
      const documented = (request ? endpoint?.request : endpoint?.responses?.[0]?.fields)?.find(field => split(field.path) === split(path));
      const type = documented?.type === "integer" ? "number" : typeof documented?.type === "string" ? documented.type : node.children.length ? "object" : nil ? "null" : "string";
      const key = JSON.stringify(path);
      if (!fields.has(key)) {
        let example;
        if (!node.children.length) {
          const text = node.textContent;
          example = nil ? null : type === "number" && text.trim() && Number.isFinite(Number(text)) ? Number(text) :
            type === "boolean" && /^(true|false|1|0)$/.test(text.trim()) ? ["true","1"].includes(text.trim()) : text;
        }
        fields.set(key,{path,type,namespace,inferred:true,...(example !== undefined ? {example} : {})});
      }
      const groups = new Map();
      for (const child of node.children) {
        const name = checkKey(child.localName);
        if (!groups.has(name)) groups.set(name,[]);
        groups.get(name).push(child);
      }
      for (const [name,items] of groups) {
        const pathToChild = [...path,name];
        const declaredArray = (request ? endpoint?.request : endpoint?.responses?.[0]?.fields)?.some(field => field.type === "array" && split(field.path) === split(pathToChild));
        if (items.length > 1 || declaredArray) {
          fields.set(JSON.stringify(pathToChild),{path:pathToChild,type:"array",namespace:items[0].namespaceURI || "",inferred:true});
          for (const item of items.slice(0,30)) visit(item,[...pathToChild,0]);
        } else visit(items[0],pathToChild);
      }
    }
    visit(payload,[]);
    return [...fields.values()];
  }
  function decodeSoap(endpoint, text) {
    const root = xml(text);
    const ns = endpoint.soap.envelope;
    const payload = child(root,ns,"Body")?.firstElementChild;
    if (!payload || root.namespaceURI !== ns || root.localName !== "Envelope") throw Error("Expected a SOAP response envelope.");
    if (payload.localName === "Fault" && payload.namespaceURI === ns) {
      const message = [...payload.children].find(node => node.localName === "faultstring")?.textContent ||
        child(child(payload,ns,"Reason"),ns,"Text")?.textContent;
      return {fault:"SOAP Fault" + (message ? ": " + message.slice(0,1000) : ".")};
    }
    const expected = endpoint.soap.responseRoot;
    if (expected && (payload.localName !== expected.local || (payload.namespaceURI || "") !== expected.ns)) throw Error("SOAP response element does not match the WSDL operation: "+expected.local+".");
    const fields = new Map(endpoint.responses[0].fields.map(field => [split(field.path),field]));
    function value(node, path, depth) {
      if (depth > 45) throw Error("SOAP response nesting exceeds the limit.");
      if (["true","1"].includes(node.getAttributeNS(XSI,"nil"))) return null;
      if (!node.children.length) {
        const text = node.textContent;
        const type = fields.get(split(path))?.type;
        if (type === "object" && !text.trim()) return Object.create(null);
        if (type === "boolean" && /^(true|false|1|0)$/.test(text.trim())) return ["true","1"].includes(text.trim());
        const number = Number(text);
        if (type === "number" && text.trim() && Number.isFinite(number) || type === "integer" && text.trim() && Number.isSafeInteger(number)) return number;
        return text;
      }
      const output = Object.create(null);
      for (const child of node.children) {
        const name = checkKey(child.localName);
        const next = [...path,name];
        const repeat = fields.get(split(next))?.type === "array";
        const item = value(child,repeat ? [...next,0] : next,depth + 1);
        if (repeat || own(output,name)) {
          if (!own(output,name)) output[name] = [];
          else if (!Array.isArray(output[name])) output[name] = [output[name]];
          output[name].push(item);
        } else output[name] = item;
      }
      return output;
    }
    return {data:value(payload,[],0)};
  }
  return {inspectSoap, encodeSoap, decodeSoap, soapExampleFields, expandSoapSchemas, normalizeSoapRequestXml, soapHeaders};
})());
