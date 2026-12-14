"use strict";
(() => {
  const A = APIFlow;
  const $ = id => document.getElementById(id);
  function el(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(options)) {
      if (key === "text") node.textContent = value;
      else if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (value !== false && value != null) node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.flat().filter(item => item != null));
    return node;
  }
  const btn = (text, onclick, options = {}) => el("button", {text, onclick, type:"button", ...options});
  function field(name, control, extra) {
    if (!control.hasAttribute("aria-label")) control.setAttribute("aria-label", name);
    return el("label", {class:"field"}, [el("span", {text:name}), control, extra]);
  }
  const note = (text, warning = false) => el("p", {class:warning ? "warning" : "muted", text});
  const input = (value = "", options = {}) => el("input", {value, ...options});
  function textarea(value, options = {}) {
    const control = el("textarea", options);
    control.value = value;
    return control;
  }
  function select(choices, value = "") {
    const control = el("select", {}, choices.map(([id, label]) => el("option", {value:id, text:label})));
    if (choices.some(item => item[0] === value)) control.value = value;
    return control;
  }
  const checkbox = (name, checked) => {
    const control = input("", {type:"checkbox", checked});
    return {control, label:el("label", {class:"check"}, [control, name])};
  };
  let flow = A.newFlow(), apiIndex = new Map(), dirty = false, selected = "", from = "", scale = 1;
  let session = null, report = null, canvasReport = null, mappingReport = null, currentStep = "", viewerOptions = {search:"", raw:false, expanded:true};
  let samples = new Map();
  let detectingProxy = true;
  // UI-only expansion state; no changes to saved flow JSON.
  const libraryOpen = new Map(), searchOpen = new Map();
  const endpoint = node => A.findEndpoint(apiIndex,node);
  const operationLabel = (item, fallback = "") => item?.soap ? item.name + " · SOAP " + item.soap.version : item?.path ?? fallback;
  const nodeById = id => flow.nodes.find(node => node.id === id);
  const docById = id => flow.documents.find(doc => doc.id === id);
  const dialog = $("dialog");
  const methodTag = method => el("span", {class:"method", "data-method":method, text:method});
  function notify(text, error = false) {
    const notice = $("notice");
    notice.textContent = text;
    notice.className = error ? "error" : "";
    notice.hidden = !text;
  }
  function changed() { dirty = true; }
  function handle(action) {
    return async (...args) => {
      try { await action(...args); }
      catch (error) { notify(error.message, true); }
    };
  }
  function modal(title, content, actions = []) {
    if (dialog.open) dialog.close();
    const problem = el("p", {class:"warning", role:"alert", hidden:true});
    function show(error) {
      problem.textContent = error.message;
      problem.hidden = false;
    }
    const buttons = actions.map(({text, action, primary}) => btn(text, async () => {
      try { await action(); } catch (error) { show(error); }
    }, {class:primary ? "primary" : ""}));
    $("dialog-body").replaceChildren(
      el("div", {class:"dialog-head"}, [el("h2", {id:"dialog-title", text:title}), btn("Close", () => dialog.close())]),
      el("div", {class:"dialog-content stack"}, [content, problem]),
      el("div", {class:"dialog-foot"}, buttons)
    );
    dialog.setAttribute("aria-labelledby", "dialog-title");
    dialog.showModal();
    return show;
  }
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    $("dialog-body").replaceChildren();
  });
  function confirmAction(title, message, label, action) {
    modal(title, note(message, true), [{text:label, primary:true, action:async () => { await action(); dialog.close(); }}]);
  }
  function reset(next = A.newFlow(), index = new Map()) {
    flow = next;
    apiIndex = index;
    dirty = false;
    selected = "";
    from = "";
    samples = new Map();
    libraryOpen.clear();
    searchOpen.clear();
    report = canvasReport = mappingReport = null;
    currentStep = "";
    $("flow-name").value = flow.name;
    $("flow-desc").value = flow.description;
    $("endpoint-search").value = "";
    $("viewport").scrollTo(0, 0);
    setZoom(1);
    notify("");
    render();
  }
  function replaceWorkspace(action) {
    if (session) return;
    if (!dirty) action();
    else confirmAction("Discard unsaved changes?", "Save the flow first if you want to keep your edits.", "Discard Changes", action);
  }
  function refreshControls() {
    for (const id of ["new", "swagger", "import", "save", "run", "example", "empty-import", "import-results", "flow-name", "flow-desc", "transport-mode"]) $(id).disabled = Boolean(session);
    for (const id of ["swagger","empty-import","run","transport-mode"]) if (detectingProxy) $(id).disabled = true;
    $("run").disabled = Boolean(session) || detectingProxy || !flow.nodes.length;
    $("run").hidden = Boolean(session);
    $("cancel").hidden = !session;
    $("cancel").disabled = Boolean(session?.cancelled);
    $("download").disabled = Boolean(session) || !report;
    $("clear").disabled = Boolean(session) || !report;
  }
  function libraryState() {
    return $("endpoint-search").value.trim() ? searchOpen : libraryOpen;
  }
  function librarySection(key, className, title, count, defaultOpen, children) {
    const state = libraryState();
    const section = el("details", {class:className, "data-library-key":key, open:state.get(key) ?? defaultOpen}, [
      el("summary", {class:"library-summary"}, [
        el("span", {class:"library-title",text:title,title}),
        el("span", {class:"count",text:count})
      ]),
      el("div",{class:"library-content"},children)
    ]);
    section.addEventListener("toggle",()=>{
      if (section.isConnected) state.set(key,section.open);
    });
    return section;
  }
  function setLibraryExpanded(expanded) {
    const state = libraryState();
    for (const section of $("endpoints").querySelectorAll("details[data-library-key]")) {
      state.set(section.dataset.libraryKey,expanded);
      section.open = expanded;
    }
  }
  function renderLibrary() {
    const text = $("endpoint-search").value.toLowerCase().trim();
    const query = text ? text.split(/\s+/) : [];
    const searching = Boolean(text);
    const root = $("endpoints");
    const scroll = root.scrollTop;
    root.replaceChildren();
    $("api-count").textContent = flow.documents.length;
    let visibleApis = 0, visibleEndpoints = 0;
    for (const doc of flow.documents) {
      const api = apiIndex.get(doc.id);
      if (!api) continue;
      const matches = api.endpoints.filter(item => query.every(word => (doc.name.toLowerCase()+" "+item.search+" "+operationLabel(item).toLowerCase()).includes(word)));
      if (!matches.length && searching) continue;
      visibleApis++;
      visibleEndpoints += matches.length;
      const url = doc.requestedUrl || doc.sourceUrl;
      const groups = new Map();
      const groupKey = item => item.soap ? "SOAP "+item.soap.version : item.method;
      for (const item of api.endpoints) {
        const name = groupKey(item);
        if (!groups.has(name)) groups.set(name,{total:0,items:[]});
        groups.get(name).total++;
      }
      for (const item of matches) groups.get(groupKey(item)).items.push(item);
      const count = (matched,total) => searching ? matched+"/"+total : String(total);
      const contents = [
        url ? el("p", {class:"chip doc-url", text:url, title:url}) : null,
        el("div", {class:"row doc-actions"}, [
          btn("Update", () => openApiUpdate(doc), {"aria-label":"Update " + doc.name, disabled:Boolean(session)}),
          btn("Remove", () => removeApi(doc), {"aria-label":"Remove " + doc.name, disabled:Boolean(session)})
        ])
      ];
      if (api.warnings.length) contents.push(el("details", {class:"warning"}, [
        el("summary", {text:api.warnings.length + " import notes"}),
        el("ul", {}, api.warnings.map(text => el("li", {text})))
      ]));
      for (const [name,group] of groups) {
        if (!group.items.length) continue;
        const cards = group.items.map(item=>{
          const card = el("div", {class:"endpoint", draggable:session ? null : "true", title:item.name}, [
            el("div", {}, [methodTag(item.method), el("span", {class:"path", text:operationLabel(item)})]),
            btn("+", () => addNode(doc.id,item), {"aria-label":"Add " + item.method + " " + operationLabel(item), disabled:Boolean(session)})
          ]);
          card.addEventListener("dragstart",event=>{
            if (session) { event.preventDefault(); return; }
            event.dataTransfer.setData("application/x-apiflow-endpoint",JSON.stringify({doc:doc.id,method:item.method,path:item.path,operation:item.operation}));
            event.dataTransfer.effectAllowed = "copy";
          });
          return card;
        });
        // Small groups open when their API opens; large groups stay compact.
        contents.push(librarySection(doc.id+":group:"+name,"endpoint-group",name,count(group.items.length,group.total),searching || group.total <= 10,cards));
      }
      if (!matches.length) contents.push(note("No supported endpoints in this document."));
      root.append(librarySection(doc.id+":api","doc library-api",doc.name,count(matches.length,api.endpoints.length),searching,contents));
    }
    $("library-expand").disabled = $("library-collapse").disabled = !visibleApis;
    $("library-status").textContent = searching ? visibleEndpoints+" matching endpoint(s) in "+visibleApis+" API(s)" : visibleEndpoints+" endpoint(s)";
    if (!root.children.length) root.append(note(flow.documents.length ? "No matching endpoints." : "Imported REST and SOAP operations appear here."));
    root.scrollTop = scroll;
  }
  function addNode(doc, item, position) {
    if (session) return;
    if (flow.nodes.length >= A.limits.nodes) { notify("A flow can contain at most " + A.limits.nodes + " nodes.", true); return; }
    const viewport = $("viewport");
    const tail = selected ? nodeById(selected) : flow.nodes.at(-1);
    const y = (tail?.y ?? -44) + 113;
    const node = {
      id:A.id(), doc, method:item.method, path:item.path, ...(item.operation ? {operation:item.operation} : {}),
      x:Math.max(0, Math.min(2700, Math.round(position?.x ?? (tail?.x ?? viewport.scrollLeft / scale + 50)))),
      y:Math.max(0, Math.min(2070, Math.round(position?.y ?? (y > 2000 ? viewport.scrollTop / scale + 70 : y)))),
      mappings:[], allowInvalid:false
    };
    flow.nodes.push(node);
    selected = node.id;
    changed();
    render();
    if (!position) $("nodes").querySelector('[data-node="' + node.id + '"]').scrollIntoView({block:"nearest", inline:"nearest"});
  }
  function invalidateCaptured(ids) {
    if (mappingReport) mappingReport = {...mappingReport,steps:mappingReport.steps.filter(step=>!ids.has(step.id))};
  }
  function canvasStatuses() {
    return new Map((canvasReport?.steps || []).map(step => [step.id,step.status]));
  }
  function drawLines() {
    const root = $("lines");
    const svg = tag => document.createElementNS("http://www.w3.org/2000/svg",tag);
    const defs = svg("defs");
    const colors = {Pending:"#8d9bff",Running:"#ffd087",Success:"#75dfb8",Failed:"#ff7184",Skipped:"#8793a7",Cancelled:"#8793a7"};
    for (const [status,color] of Object.entries(colors)) {
      const marker = svg("marker");
      for (const [key,value] of Object.entries({id:"arrow-"+status,viewBox:"0 0 10 10",refX:"9",refY:"5",markerWidth:"7",markerHeight:"7",orient:"auto",markerUnits:"strokeWidth"})) marker.setAttribute(key,value);
      const tip = svg("polygon");
      tip.setAttribute("points","0,0 10,5 0,10");
      tip.setAttribute("fill",color);
      marker.append(tip);
      defs.append(marker);
    }
    root.replaceChildren(defs);
    const statuses = canvasStatuses();
    const slot = (edges,edge) => edges.length <= 1 ? 64 : 20 + 48 * edges.indexOf(edge) / (edges.length-1);
    for (const edge of flow.links) {
      const {from,to} = edge;
      const start = nodeById(from), end = nodeById(to);
      if (!start || !end) continue;
      const path = svg("path");
      const status = statuses.get(to) || "Pending";
      // End outside the destination card so the arrowhead is not hidden by it.
      const sx = start.x + 208, sy = start.y + slot(flow.links.filter(link => link.from === from),edge);
      const ex = end.x - 3, ey = end.y + slot(flow.links.filter(link => link.to === to),edge);
      const bend = Math.max(65, Math.abs(sy - ey) / 2);
      path.setAttribute("d", "M" + sx + "," + sy + " C" + (sx + bend) + "," + sy + " " + (ex - bend) + "," + ey + " " + ex + "," + ey);
      path.setAttribute("data-status",status);
      path.setAttribute("marker-end","url(#arrow-"+status+")");
      root.append(path);
    }
  }
  function refreshCanvasStatuses() {
    const statuses = canvasStatuses();
    for (const card of $("nodes").children) {
      const status = statuses.get(card.dataset.node) || "";
      card.dataset.status = status;
      const label = card.querySelector(".node-step");
      if (label) {
        label.textContent = status || label.dataset.step;
        label.className = "node-step" + (status ? " "+status : "");
      }
    }
    drawLines();
  }
  function connect(to) {
    if (session || !from) return;
    if (!A.canConnect(flow,from,to)) {
      notify("Connection is duplicate, would create a cycle, or exceeds the connection limit.", true);
      return;
    }
    flow.links.push({from, to});
    canvasReport = null;
    selected = to;
    from = "";
    changed();
    notify("");
    render();
  }
  function pruneMappings() {
    let removed = 0;
    for (const node of flow.nodes) {
      const sourceIds = new Set(A.preceding(flow, node.id).map(item => item.id));
      node.mappings = node.mappings.filter(mapping => {
        if (mapping.kind !== "response" || sourceIds.has(mapping.source)) return true;
        removed++;
        return false;
      });
    }
    return removed;
  }
  function removeEdge(edge) {
    if (session) return;
    confirmAction("Remove connection?","Only this connection and mappings that become unreachable will be removed.","Remove Connection",() => {
      flow.links = flow.links.filter(link => link.from !== edge.from || link.to !== edge.to);
      canvasReport = null;
      const removed = pruneMappings();
      changed();
      render();
      notify(removed ? "Removed "+removed+" unreachable response mapping(s)." : "Connection removed.");
    });
  }
  function connectionList(node) {
    const order = A.executionOrder(flow);
    const label = id => {
      const entry = nodeById(id);
      return "Step "+(order.findIndex(n => n.id === id)+1)+" · "+entry.method+" "+operationLabel(endpoint(entry),entry.path);
    };
    const incoming = flow.links.filter(link => link.to === node.id);
    const outgoing = flow.links.filter(link => link.from === node.id);
    const list = (name,edges,other) => el("div",{class:"stack"},[
      el("h3",{text:name+" ("+edges.length+")"}),
      ...(edges.length ? edges.map(edge => el("div",{class:"row"},[
        el("span",{class:"path",text:label(edge[other])}),
        btn("Remove",()=>removeEdge(edge),{disabled:Boolean(session),"aria-label":"Remove connection to "+label(edge[other])})
      ])) : [note("None")])
    ]);
    return el("div",{class:"stack"},[list("Inputs",incoming,"from"),list("Outputs",outgoing,"to")]);
  }
  function removeConnection(node, removeNode) {
    if (session) return;
    confirmAction(removeNode ? "Delete node?" : "Disconnect node?", "Connections and any response mappings that become unreachable will be removed.", removeNode ? "Delete Node" : "Disconnect", () => {
      flow.links = flow.links.filter(link => link.from !== node.id && link.to !== node.id);
      canvasReport = null;
      if (removeNode) {
        flow.nodes = flow.nodes.filter(item => item !== node);
        samples.delete(node.id);
        invalidateCaptured(new Set([node.id]));
        if (selected === node.id) selected = "";
      }
      from = "";
      const removed = pruneMappings();
      notify(removed ? "Removed " + removed + " unreachable response mapping(s)." : "");
      changed();
      render();
    });
  }
  function renderCanvas() {
    const root = $("nodes");
    root.replaceChildren();
    $("empty").hidden = Boolean(flow.nodes.length);
    $("world").hidden = !flow.nodes.length;
    $("node-count").textContent = flow.nodes.length + (flow.nodes.length === 1 ? " node" : " nodes");
    for (const [index, node] of A.executionOrder(flow).entries()) {
      const selectNode = () => {
        selected = node.id;
        for (const card of root.children) card.classList.toggle("selected", card.dataset.node === selected);
        renderDetails();
      };
      const item = endpoint(node);
      const label = operationLabel(item,node.path) + (item ? "" : " (unavailable)");
      const head = btn("", selectNode, {class:"node-title", "aria-label":"Select " + node.method + " " + label});
      head.append(methodTag(node.method), el("span", {class:"path", text:label, title:label}));
      const incoming = flow.links.filter(link => link.to === node.id).length;
      const outgoing = flow.links.filter(link => link.from === node.id).length;
      const card = el("article", {class:"node" + (selected === node.id ? " selected" : ""), "data-node":node.id}, [
        head, el("div", {class:"ports"}, [
          btn("In "+incoming, () => connect(node.id), {disabled:Boolean(session) || !from || !A.canConnect(flow,from,node.id), title:incoming+" incoming connection(s)", "aria-label":"Connect to step " + (index + 1)}),
          el("span", {class:"node-step","data-step":"Step " + (index + 1),text:"Step " + (index + 1)}),
          btn("Out "+outgoing, () => {
            from = from === node.id ? "" : node.id;
            notify(from ? "Select any valid In port. This source may have multiple destinations." : "");
            renderCanvas();
            root.querySelector('[data-node="' + node.id + '"] .ports button:last-child').focus();
          }, {disabled:Boolean(session) || flow.links.length >= A.MAX_LINKS, title:outgoing+" outgoing connection(s)", "aria-label":"Connect from step " + (index + 1), "aria-pressed":String(from === node.id)})
        ])
      ]);
      function move(x, y) {
        node.x = Math.max(0, Math.min(2700, Math.round(x)));
        node.y = Math.max(0, Math.min(2070, Math.round(y)));
        card.style.left = node.x + "px";
        card.style.top = node.y + "px";
      }
      move(node.x, node.y);
      head.addEventListener("keydown", event => {
        const direction = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[event.key];
        if (!direction || session) return;
        event.preventDefault();
        move(node.x + direction[0] * 16, node.y + direction[1] * 16);
        drawLines();
        changed();
      });
      head.addEventListener("pointerdown", event => {
        if (session || event.button !== 0) return;
        const {clientX, clientY, pointerId} = event;
        const {x, y} = node;
        head.setPointerCapture(pointerId);
        const drag = event => {
          const dx = event.clientX - clientX, dy = event.clientY - clientY;
          if (Math.abs(dx) + Math.abs(dy) < 3 && node.x === x && node.y === y) return;
          move(x + dx / scale, y + dy / scale);
          drawLines();
          changed();
        };
        head.addEventListener("pointermove", drag);
        head.addEventListener("lostpointercapture", () => head.removeEventListener("pointermove", drag), {once:true});
      });
      root.append(card);
    }
    refreshCanvasStatuses();
  }
  function editServerAddress(node) {
    if (session) return;
    const original = A.findEndpoint(apiIndex,{...node,serverOverride:undefined});
    const current = endpoint(node);
    if (!original || !current) return;
    const address = input(node.serverOverride || original.baseUrl || "",{type:"url",maxlength:4096,spellcheck:"false"});
    const same = checkbox("Apply to existing nodes in this API with the same documented server and no separate override",false);
    const status = note("");
    const https = btn("Use HTTPS",()=>{
      try {
        const url = new URL(address.value);
        if (url.protocol !== "http:") throw Error("Enter an HTTP address first.");
        url.protocol = "https:";
        address.value = url.href;
        status.textContent = "Check that this HTTPS address is supported by the service before running.";
      } catch(error) { status.textContent = error.message; }
    });
    const apply = override => {
      const candidates = [node];
      if (same.control.checked && original.baseUrl) for (const other of flow.nodes) {
        if (other === node || other.doc !== node.doc || other.serverOverride) continue;
        if (A.findEndpoint(apiIndex,other)?.baseUrl === original.baseUrl) candidates.push(other);
      }
      invalidateCaptured(new Set(candidates.map(candidate=>candidate.id)));
      for (const candidate of candidates) {
        if (override) candidate.serverOverride = override;
        else delete candidate.serverOverride;
      }
      changed();
      dialog.close();
      renderDetails();
      notify("Server address updated for "+candidates.length+" node(s).");
    };
    modal("Server Address · "+operationLabel(current),el("div",{class:"stack"},[
      note("Documented address: "+(original.baseUrl || "(not available)")),
      note(current.soap ? "Enter the complete SOAP service URL, not the WSDL URL." : "Enter the REST base URL including its base path, not the individual endpoint."),
      field("Server address",address),
      https,status,same.label,
      note("Only use addresses you trust. Direct mode uses browser security restrictions; proxy mode uses its configured destination policy. TLS certificate checks remain enabled.",true)
    ]),[
      {text:"Reset to Document",action:()=>apply(undefined)},
      {text:"Save Server Address",primary:true,action:()=>apply(A.serverOverride(address.value))}
    ]);
  }
  function renderDetails() {
    const root = $("details");
    const node = nodeById(selected);
    const item = node && endpoint(node);
    $("configure").disabled = Boolean(session) || !item;
    $("configure").textContent = item && !A.preceding(flow,node.id).length ? "Enter Request Data" : "Configure Mapping";
    if (!node) {
      root.className = "scroll muted";
      root.textContent = "Select a node to edit its settings and field mappings.";
      return;
    }
    if (!item) {
      root.className = "scroll stack";
      root.replaceChildren(
        el("h3", {text:"Operation unavailable"}),
        el("code", {text:node.method + " " + node.path}),
        note("The current API definition no longer contains this operation. Update the definition or replace this node."),
        connectionList(node),
        btn("Delete Node", () => removeConnection(node,true), {class:"danger", disabled:Boolean(session)})
      );
      return;
    }
    const negative = checkbox("Allow invalid inputs", node.allowInvalid);
    negative.control.disabled = Boolean(session);
    negative.control.onchange = () => { node.allowInvalid = negative.control.checked; changed(); };
    root.className = "scroll stack";
    root.replaceChildren(
      el("div", {class:"row"}, [methodTag(item.method), el("code", {text:item.path})]),
      el("h3", {text:item.name}), note(docById(node.doc).name),
      el("div",{class:"stack"},[
        note("Server: "+(item.baseUrl || "(not available)")),
        A.getTransportMode() === "direct" && A.mixedContentRisk(item.baseUrl) ? note("HTTP from an HTTPS page may be blocked as Mixed Content.",true) : null,
        btn("Server Address",()=>editServerAddress(node),{disabled:Boolean(session)})
      ]),
      !A.preceding(flow,node.id).length ? btn("Enter Request Data", () => openRequestData(node), {class:"primary", disabled:Boolean(session)}) : null,
      btn("Edit Field Mappings", () => openMapping(node), {class:A.preceding(flow,node.id).length ? "primary" : "", disabled:Boolean(session)}),
      btn("Request / Response Contract",()=>openContract(node),{disabled:Boolean(session)}),
      note((node.soapRequestXml ? "Saved SOAP XML request · " : "")+node.mappings.filter(mapping => mapping.kind !== "omit").length + " mapped field(s)"),
      negative.label, note("For negative tests, allow missing fields or invalid values. A usable URL is still required."),
      el("hr", {class:"divider"}),
      connectionList(node),
      el("div", {class:"row"}, [
        btn("Disconnect All", () => removeConnection(node, false), {disabled:Boolean(session) || !flow.links.some(link => link.from === node.id || link.to === node.id)}),
        btn("Delete Node", () => removeConnection(node, true), {class:"danger", disabled:Boolean(session)})
      ]),
      note("Use the In and Out ports to add multiple connections. All upstream inputs complete before this node runs. Arrow keys move a focused node.")
    );
  }
  function setZoom(next) {
    scale = Math.min(1.7, Math.max(.45, next));
    $("world").style.transform = "scale(" + scale + ")";
    $("zoom-reset").textContent = Math.round(scale * 100) + "%";
  }
  const viewport = $("viewport");
  viewport.addEventListener("dragover", event => {
    if (!session && event.dataTransfer.types.includes("application/x-apiflow-endpoint")) event.preventDefault();
  });
  viewport.addEventListener("drop", handle(event => {
    if (session || !event.dataTransfer.types.includes("application/x-apiflow-endpoint")) return;
    event.preventDefault();
    const data = A.parse(event.dataTransfer.getData("application/x-apiflow-endpoint"));
    const item = endpoint(data);
    if (!item) throw Error("Endpoint no longer exists.");
    const rect = viewport.getBoundingClientRect();
    addNode(data.doc, item, {x:(event.clientX - rect.left + viewport.scrollLeft) / scale - 104, y:(event.clientY - rect.top + viewport.scrollTop) / scale - 23});
  }));
  viewport.addEventListener("pointerdown", event => {
    if (event.target !== viewport || event.button !== 0) return;
    const {clientX, clientY, pointerId} = event;
    const {scrollLeft, scrollTop} = viewport;
    viewport.setPointerCapture(pointerId);
    viewport.classList.add("panning");
    function move(event) { viewport.scrollTo(scrollLeft + clientX - event.clientX, scrollTop + clientY - event.clientY); }
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("lostpointercapture", () => {
      viewport.removeEventListener("pointermove", move);
      viewport.classList.remove("panning");
    }, {once:true});
  });
  function schemaTree(fields, renderField) {
    const root = {children:new Map()};
    for (const field of fields) {
      let branch = root;
      for (const raw of field.path) {
        const part = String(raw);
        if (!branch.children.has(part)) branch.children.set(part, {children:new Map()});
        branch = branch.children.get(part);
      }
      branch.field = field;
    }
    function tree(branch, label) {
      const current = branch.field ? renderField(branch.field, label) : null;
      if (!branch.children.size) return current;
      const children = [...branch.children].map(([part, child]) => tree(child, String(part)));
      return el("details", {open:true}, [el("summary", {text:label}), current, el("div", {class:"tree-level"}, children)]);
    }
    return tree(root, "Root") || note("No matching fields.");
  }
  function openRequestData(node) {
    const item = endpoint(node);
    if (!item || session || A.preceding(flow,node.id).length) return;
    if (item.soap) return openSoapRequestData(node,item);
    const data = A.manualRequestData(node,item);
    const template = A.requestTemplate(item,node.requestExample || []);
    const initialData = node.mappings.length ? data : template;
    const controls = new Map();
    const bodyAllowed = !["GET","HEAD"].includes(item.method);
    for (const location of ["path","query","header","body"]) {
      if (location === "body" && !bodyAllowed) continue;
      const initial = A.own(initialData,location) ? A.pretty(initialData[location]) : "";
      const placeholder = A.own(template,location) ? A.pretty(template[location]) : location === "body" ? '{"field":"value"}' : "{}";
      controls.set(location,textarea(initial,{placeholder,rows:location === "body" ? 9 : 3,maxlength:A.limits.request,spellcheck:"false"}));
    }
    const names = {path:"Path parameters (JSON object)",query:"Query parameters (JSON object)",header:"Request headers (JSON object)",body:item.soap ? "SOAP body fields (JSON object)" : "Request body (JSON)"};
    const content = el("div",{class:"stack"},[
      note("Enter actual request values for the first node. These values are saved in the flow JSON and sent when the flow runs. Leave an optional field out; a blank body means no body."),
      note("The initial schema values are editable placeholders, not verified service data. Use JSON strings in quotes, numbers and booleans without quotes."),
      btn("Fill empty editors with schema template",() => {
        for (const [location,control] of controls) {
          if ((!control.value.trim() || location !== "body" && control.value.trim() === "{}") && A.own(template,location)) control.value = A.pretty(template[location]);
        }
      }),
      ...[...controls].map(([location,control]) => field(names[location],control))
    ]);
    modal("Enter Request Data · "+node.method+" "+operationLabel(item),content,[{text:"Save Request Data",primary:true,action:() => {
      const values = {path:{},query:{},header:{}};
      for (const [location,control] of controls) {
        if (!control.value.trim()) continue;
        try { values[location] = A.parse(control.value); }
        catch (error) { throw Error(names[location]+": "+error.message); }
      }
      const next = A.manualRequestMappings(values,item,node.requestExample || []);
      node.mappings = next;
      changed();
      dialog.close();
      renderDetails();
      notify("Request data saved.");
    }}]);
  }
  function openSoapRequestData(node,item) {
    const requestExample = node.requestExample || [];
    const merged = {...item,request:A.mergeFields(item.request,requestExample)};
    const data = A.manualRequestData(node,item);
    const template = A.requestTemplate(item,requestExample);
    const generate = body => A.encodeSoap(merged,body,new Headers(),true);
    const xmlInput = textarea(node.soapRequestXml || generate(A.own(data,"body") ? data.body : template.body),{
      rows:18,maxlength:A.limits.request,spellcheck:"false",wrap:"off","aria-label":"SOAP XML request"
    });
    const headerInput = textarea(A.pretty(data.header),{rows:4,maxlength:A.limits.request,spellcheck:"false"});
    const message = note("");
    message.setAttribute("role","status");
    const validate = () => A.normalizeSoapRequestXml(item,xmlInput.value);
    const content = el("div",{class:"stack"},[
      note("Edit the actual SOAP XML envelope. Namespaces, XML attributes, SOAP Header and body element order are preserved. A standalone WSDL request element is automatically wrapped in the correct envelope."),
      note("SOAP "+item.soap.version+" · "+item.soap.requestRoot.local+" · "+(item.soap.requestRoot.ns || "(no namespace)")),
      el("div",{class:"row"},[
        btn("Generate WSDL XML Template",()=>{
          if (xmlInput.value.trim() && !window.confirm("Replace the current XML with the WSDL template?")) return;
          xmlInput.value = generate(template.body);
          message.textContent = "Template generated. Replace placeholder values before running.";
        }),
        btn("Validate XML",()=>{
          try { validate(); message.textContent = "XML is well-formed and matches the SOAP envelope and operation."; }
          catch(error) { message.textContent = error.message; }
        })
      ]),
      field("SOAP Request (XML)",xmlInput),
      field("Additional HTTP headers (JSON object)",headerInput),
      note("Content-Type and SOAPAction are generated from the WSDL unless supplied. SOAP envelope headers belong inside the XML."),
      message
    ]);
    modal("Enter Request Data · SOAP "+item.name,content,[{text:"Save XML Request",primary:true,action:()=>{
      const raw = validate();
      const headers = headerInput.value.trim() ? A.parse(headerInput.value) : {};
      const mappings = A.manualRequestMappings({path:{},query:{},header:headers},item);
      const examples = A.normalizeRequestExample(A.soapExampleFields(item,raw,true));
      node.mappings = mappings;
      node.requestExample = examples;
      node.soapRequestXml = raw;
      changed();
      dialog.close();
      renderDetails();
      notify("SOAP XML request saved.");
    }}]);
  }
  function openContract(node) {
    const item = endpoint(node);
    if (!item) return;
    const template = A.requestTemplate(item,node.requestExample || []);
    const saved = A.manualRequestData(node,item);
    const req = item.soap ? node.soapRequestXml || A.encodeSoap(item,A.own(saved,"body") ? saved.body : template.body,new Headers(),true) : A.pretty(node.mappings.length ? saved : template);
    const sections = item.responses.map(variant=>{
      let preview;
      try { preview = A.responsePreview(item,variant); } catch { /* Show the schema fields even if an example cannot be generated. */ }
      return el("details",{open:Boolean(preview !== undefined && (item.soap || /^2/i.test(variant.status)))},[
        el("summary",{text:variant.status+" · "+(variant.type || "unspecified")+" · "+variant.fields.length+" fields"}),
        variant.noBody ? note("This response has no body by protocol.") :
          variant.undocumented ? note("The contract does not define a response schema. Capture a real response or add a response example in Mapping.",true) :
          variant.rawOnly ? note("This media type is mapped as raw text only.") :
          note("Generated contract example — not a live service response."),
        preview !== undefined ? el("pre",{text:preview}) : null,
        variant.fields.length ? el("pre",{text:variant.fields.map(f=>(A.pointer(f.path)||"(root)")+" · "+(f.type || "unspecified")).join("\n")}) : null,
        variant.headers?.length ? note("Headers: "+variant.headers.join(", ")) : null
      ]);
    });
    const actual = mappingReport?.steps.find(step=>step.id === node.id)?.response;
    modal("Request / Response Contract · "+operationLabel(item),el("div",{class:"stack"},[
      el("h3",{text:"Request"}),
      item.requestSchemaUnavailable ? note("WSDL request schema unavailable. Update the WSDL to resolve external XSDs.",true) : null,
      note("Current manual data or generated schema template. Response mappings are resolved only at run time."),
      el("pre",{text:req ?? "(no request body)"}),
      el("h3",{text:"Response contracts"}),
      ...(sections.length ? sections : [note("No response definitions in the API contract.")]),
      node.responseExample?.length ? el("details",{open:true},[el("summary",{text:"Saved response example fields (design only)"}),el("pre",{text:node.responseExample.map(f=>(A.pointer(f.path)||"(root)")+" · "+(f.type || "unspecified")+(A.own(f,"example") ? " = "+A.pretty(f.example) : "")).join("\n")})]) : null,
      actual ? el("details",{open:true},[el("summary",{text:"Actual captured response · HTTP "+actual.httpStatus}),el("pre",{text:typeof actual.body === "string" ? actual.body : A.pretty(actual.body)})]) : note("No actual response captured for this node yet.")
    ]),[{text:"Configure Mapping",primary:true,action:()=>openMapping(node)}]);
  }
  function openMapping(node) {
    const item = endpoint(node);
    const earlier = A.preceding(flow, node.id);
    const stepNumbers = new Map(A.executionOrder(flow).map((entry,index) => [entry.id,index+1]));
    const mappings = structuredClone(node.mappings);
    const replaceXml = checkbox("Replace saved XML with generated field mappings (XML headers and attributes will not be retained)",false);
    const hasBodyMappings = () => mappings.some(mapping => mapping.location === "body");
    let requestExample = structuredClone(node.requestExample || []);
    const left = el("div", {class:"tree", "aria-label":"Response field tree"});
    const right = el("div", {class:"tree", "aria-label":"Request field tree"});
    const source = select([...earlier.map(entry => [entry.id, stepNumbers.get(entry.id) + ". " + entry.method + " " + operationLabel(endpoint(entry),entry.path)]),
      [node.id, "Current node · response preview"]], earlier.at(-1)?.id || node.id);
    const canMapSource = () => earlier.some(entry=>entry.id === source.value);
    const responseSample = id => samples.get(id) || nodeById(id)?.responseExample;
    const variants = select([]);
    const responsePart = select([["body","Body"],["header","Headers"]]);
    const search = input("", {type:"search", placeholder:"Search mapping fields…", "aria-label":"Search mapping fields"});
    const filter = select([["all","All request fields"],["required","Required"],["mapped","Mapped"]]);
    filter.setAttribute("aria-label", "Filter request fields");
    const location = select([["body","Body"],["path","Path"],["query","Query"],["header","Header"]]);
    const target = input("", {placeholder:"/customer/id", maxlength:1200});
    const kind = select([["manual","Manual JSON value"],...(earlier.length ? [["response","Earlier node response"]] : []),["omit","Do not send"]]);
    const sourcePath = input("", {placeholder:"/accounts/0/id", maxlength:1200});
    const sourceHeader = input("", {placeholder:"Location or X-Correlation-Id", maxlength:256});
    const value = textarea("", {placeholder:'"text", 0, false, null, [] or {}', maxlength:100000});
    const bearer = checkbox("Add Bearer prefix", false);
    const responseField = field("Response body pointer", sourcePath);
    const headerField = field("Response header name", sourceHeader);
    const valueField = field("Manual value (JSON)", value);
    const preview = el("pre");
    const responsePreview = el("pre");
    const responseNotice = note("");
    const list = el("div", {class:"mapping-list"});
    const sampleInput = input("", {type:"file", accept:".json,.xml,.soap", hidden:true});
    const sampleText = textarea("", {maxlength:A.limits.import, rows:6});
    const sampleTitle = el("h3");
    let sampleSide = "", sampleNode = "";
    const samplePanel = el("div", {class:"fields", hidden:true}, [
      sampleTitle, field("Example body",sampleText),
      el("div", {class:"row"}, [
        btn("Use Example", () => applySample(sampleText.value)),
        btn("Open File", () => sampleInput.click()),
        btn("Cancel", () => { samplePanel.hidden = true; sampleText.value = ""; }),
        sampleInput
      ])
    ]);
    const loadExample = btn("Add Response Example", () => openSample("response",source.value));
    const loadRequest = btn("Add Request Example", () => openSample("request",node.id), {disabled:["GET","HEAD"].includes(item.method)});
    const message = note("", true);
    message.setAttribute("role","status");
    const sourceOptions = el("div", {class:"row"}, [source, responsePart, variants, loadExample]);
    responsePart.setAttribute("aria-label","Response part");
    source.setAttribute("aria-label", "Source node (any earlier connected step)");
    variants.setAttribute("aria-label", "Response status and media type");
    const current = () => [location.value, target.value];
    const entryKey = mapping => mapping.location + "\n" + A.pointer(mapping.path);
    const targetKey = () => current().join("\n");
    function toggleFields() {
      const header = responsePart.value === "header";
      responseField.hidden = kind.value !== "response" || header;
      headerField.hidden = kind.value !== "response" || !header;
      loadExample.hidden = variants.hidden = header;
      valueField.hidden = kind.value !== "manual";
      bearer.label.hidden = location.value !== "header" || kind.value === "omit";
    }
    let pickedSource = false;
    function selectSource(path, header) {
      if (!canMapSource()) return;
      pickedSource = true;
      responsePart.value = header ? "header" : "body";
      if (header) sourceHeader.value = header;
      else sourcePath.value = path;
      if (earlier.length) kind.value = "response";
      toggleFields();
    }
    function editTarget(field, respectResponse = true) {
      const keepResponse = respectResponse && pickedSource && kind.value === "response" && canMapSource();
      location.value = field.location;
      target.value = A.pointer(field.path);
      const mapped = mappings.find(mapping => entryKey(mapping) === targetKey());
      if (!mapped) {
        if (!keepResponse) {
          kind.value = "manual";
          const documented = A.mergeFields(item.request,requestExample).find(entry => entryKey(entry) === entryKey(field)) || field;
          const existingData = A.manualRequestData({mappings,requestExample},item);
          const template = A.requestTemplate(item,requestExample);
          const previous = A.read(existingData[field.location],field.path);
          const sample = A.read(template[field.location],field.path);
          value.value = A.pretty(previous !== A.MISSING && previous !== undefined ? previous :
            sample !== A.MISSING && sample !== undefined ? sample : A.fieldValue(documented));
          bearer.control.checked = false;
        }
      } else if (!keepResponse) {
        kind.value = mapped.kind;
        value.value = A.pretty(mapped.value) ?? "";
        bearer.control.checked = mapped.prefix;
        if (mapped.source) {
          source.value = mapped.source;
          responsePart.value = mapped.sourceHeader ? "header" : "body";
          if (mapped.sourceHeader) sourceHeader.value = mapped.sourceHeader;
          else sourcePath.value = A.pointer(mapped.sourcePath);
          fillVariants();
        }
      }
      if (!keepResponse) pickedSource = false;
      toggleFields();
      updateTrees();
    }
    function capturedFields(sourceNode) {
      const step = mappingReport?.steps.find(step => step.id === sourceNode);
      if (!step?.response || step.response.truncated || step.response.body === undefined) return [];
      const found = nodeById(sourceNode);
      const operation = found && endpoint(found);
      const body = step.response.body;
      if (operation?.soap) {
        try {
          const decoded = A.decodeSoap(operation,body);
          return decoded.fault ? [] : A.exampleFields(decoded.data,true);
        } catch { return []; }
      }
      // Empty text from a bodyless response is not a selectable captured value.
      if (body === "" && !A.isJson(step.response.headers?.["content-type"] || "")) return [];
      const fields = A.exampleFields(body,true);
      return fields;
    }
    let captured = [];
    function fillVariants() {
      const selectedNode = nodeById(source.value);
      const candidate = selectedNode && endpoint(selectedNode);
      const choices = candidate ? candidate.responses.map((entry, index) => [String(index), entry.status + (entry.type ? " · " + entry.type : "") + " · " + entry.fields.length + " fields"]) : [];
      captured = capturedFields(source.value);
      if (captured.length) choices.push(["captured","Captured response"]);
      if (responseSample(source.value)?.length) choices.push(["sample","Saved response example (design only)"]);
      variants.replaceChildren(...choices.map(([value, text]) => el("option", {value,text})));
      variants.disabled = !choices.length;
      source.disabled = !earlier.length;
      responsePart.disabled = loadExample.disabled = !candidate;
      const successful = candidate?.responses.findIndex(response => /^2(?:\d\d|XX)$/i.test(response.status) && response.fields.length > 0) ?? -1;
      const successWithoutSchema = candidate?.responses.findIndex(response=>/^2(?:\d\d|XX)$/i.test(response.status)) ?? -1;
      const usable = candidate?.responses.findIndex(response => response.fields.length > 0) ?? -1;
      if (captured.length) variants.value = "captured";
      else if (responseSample(source.value)?.length) variants.value = "sample";
      else if (successful >= 0) variants.value = String(successful);
      else if (successWithoutSchema >= 0) variants.value = String(successWithoutSchema);
      else if (usable >= 0) variants.value = String(usable);
    }
    function openSample(side,id) {
      sampleSide = side;
      sampleNode = id;
      sampleTitle.textContent = side === "request" ? "Request example" : "Response example";
      sampleText.value = "";
      sampleText.placeholder = endpoint(nodeById(id))?.soap ? "Paste the SOAP XML envelope or its body element" : "Paste a JSON body";
      samplePanel.hidden = false;
      sampleText.focus();
    }
    function applySample(text) {
      try {
        const selectedNode = nodeById(sampleNode);
        const operation = selectedNode && endpoint(selectedNode);
        if (!operation || !text.trim()) throw Error("Enter an example body for an available operation.");
        const fields = operation.soap && text.trimStart().startsWith("<")
          ? A.soapExampleFields(operation,text,sampleSide === "request")
          : A.exampleFields(A.parse(text));
        if (!fields.length) throw Error("The example did not contain any fields.");
        if (sampleSide === "request") requestExample = A.normalizeRequestExample(fields);
        else {
          const clean = A.normalizeResponseExample(fields);
          selectedNode.responseExample = clean;
          samples.set(sampleNode,clean);
          changed();
          source.value = sampleNode;
          responsePart.value = "body";
          fillVariants();
          variants.value = "sample";
          toggleFields();
        }
        samplePanel.hidden = true;
        sampleText.value = "";
        message.textContent = "";
        updateSummary();
      } catch (error) { message.textContent = error.message; }
    }
    function updateTrees() {
      const q = search.value.trim().toLowerCase();
      const match = field => (field.location || "response").includes(q) || A.pointer(field.path).toLowerCase().includes(q);
      const sourceNode = nodeById(source.value);
      const sourceEndpoint = sourceNode && endpoint(sourceNode);
      const sample = responseSample(source.value);
      const variant = sourceEndpoint?.responses[Number(variants.value)];
      const sources = variants.value === "sample" ? sample : variants.value === "captured" ? captured : variant?.fields;
      const actual = mappingReport?.steps.find(step=>step.id === source.value)?.response;
      responsePreview.textContent = "";
      responseNotice.textContent = "";
      if (responsePart.value === "header") {
        responseNotice.textContent = "HTTP response headers";
        if (actual) responsePreview.textContent = A.pretty(actual.headers || {});
      } else if (variants.value === "captured" && actual) {
        responseNotice.textContent = "Actual captured response · HTTP "+actual.httpStatus;
        responsePreview.textContent = typeof actual.body === "string" ? actual.body : A.pretty(actual.body);
      } else if (variants.value === "sample") {
        responseNotice.textContent = "User-supplied example — design only, never a simulated service result.";
        responsePreview.textContent = (sample || []).filter(f=>A.own(f,"example")).map(f=>(A.pointer(f.path)||"(root)")+" = "+A.pretty(f.example)).join("\n");
      } else {
        responseNotice.textContent = variant?.noBody ? "No response body." : variant?.undocumented ? "Response body not documented." : "Generated contract example — not an actual service response.";
        try { responsePreview.textContent = A.responsePreview(sourceEndpoint,variant) ?? ""; } catch { /* Keep the field tree available. */ }
      }
      function draggableSource(label, path, header) {
        if (!canMapSource()) return btn(label, () => {
          message.textContent = "Response preview: "+(header || path || "(entire response)")+". Select an earlier connected node to map, or connect a later node to this one.";
        }, {title:"Inspect response field (preview only)"});
        const button = btn(label, () => { selectSource(path,header); updateTrees(); }, {draggable:"true",class:pickedSource && (header ? responsePart.value === "header" && sourceHeader.value === header : responsePart.value === "body" && sourcePath.value === path) ? "chosen" : ""});
        button.addEventListener("dragstart", event => {
          event.dataTransfer.setData("application/x-apiflow-mapping", JSON.stringify({source:source.value,path,header}));
          event.dataTransfer.effectAllowed = "copy";
        });
        return button;
      }
      if (responsePart.value === "header" && sourceEndpoint) {
        const documented = sourceEndpoint?.responses.flatMap(variant => variant.headers || []) || [];
        const observed = actual?.headers || {};
        const names = [...new Set([...documented,...Object.keys(observed)].map(name => name.toLowerCase()))].sort();
        left.replaceChildren(...names.filter(name => name.includes(q)).map(name => draggableSource(name,undefined,name)),
          note(canMapSource() ? "Select a header or enter its name manually. Direct mode requires CORS-exposed headers." : "Current response headers are preview-only; choose an earlier node to map."));
      } else {
        const dynamicSource = field => {
          const path = A.pointer(field.path);
          const label = (path || "(entire response)") + (field.type ? " · " + field.type : "") + (A.own(field,"example") ? " · "+String(A.pretty(field.example)).slice(0,70) : "");
          if (!field.dictionary) return draggableSource(label,path);
          const key = input("",{placeholder:"Actual dictionary key",maxlength:200,"aria-label":"Dictionary key for "+(path || "response")});
          return el("div",{class:"stack"},[draggableSource(label,path),el("div",{class:"row"},[key,btn("Select key",()=>{
            try {
              if (!key.value.trim()) throw Error("Enter an actual dictionary key.");
              selectSource(A.pointer([...field.path,A.checkKey(key.value)]));
              updateTrees();
            } catch(error) { message.textContent=error.message; }
          },{disabled:!canMapSource()})])]);
        };
        if (sources?.length && !variant?.undocumented) left.replaceChildren(schemaTree(sources.filter(match),dynamicSource));
        else if (variant?.noBody) left.replaceChildren(note("No body is allowed for this response by HTTP or SOAP protocol. Select Headers or another response."));
        else left.replaceChildren(note(variant?.rawOnly ? "This media type is available as raw text only. Select the JSON response variant for structured fields." :
          sourceEndpoint?.soap ? "Response schema unavailable. Update the WSDL to resolve its XSD or add a real XML response example." :
          "No response schema is declared for this operation/status. Add a JSON example or capture a real response; mapping requires an actual returned value."),
          draggableSource("(entire response · if returned)",""));
        if (!canMapSource()) left.append(note("Current response is preview-only. Select an earlier connected node to map its response."));
      }
      const groups = new Map();
      for (const field of A.mergeFields(item.request,requestExample)) {
        const mapped = mappings.some(mapping => mapping.kind !== "omit" && entryKey(mapping) === entryKey(field));
        if (!match(field) || filter.value === "required" && !field.required || filter.value === "mapped" && !mapped) continue;
        if (!groups.has(field.location)) groups.set(field.location, []);
        groups.get(field.location).push(field);
      }
      right.replaceChildren(...[...groups].map(([location, fields]) => el("details", {open:true}, [
        el("summary", {text:location}),
        schemaTree(fields, field => {
          const path = A.pointer(field.path);
          const mapped = mappings.some(mapping => mapping.kind !== "omit" && entryKey(mapping) === entryKey(field));
          const button = btn((path || "(entire body)") + (field.required ? " *" : "") + (field.type ? " · " + field.type : "") + (field.format === "binary" || field.unsupported ? " · inspection only" : "") + (mapped ? " ✓" : ""), () => {
            try { editTarget(field); message.textContent = ""; } catch(error) { message.textContent = error.message; }
          }, {class:entryKey(field) === targetKey() ? "chosen" : ""});
          button.addEventListener("dragover", event => { if (event.dataTransfer.types.includes("application/x-apiflow-mapping")) event.preventDefault(); });
          button.addEventListener("drop", event => {
            event.preventDefault();
            try {
              const data = A.parse(event.dataTransfer.getData("application/x-apiflow-mapping"));
              if (!earlier.some(node => node.id === data.source)) throw Error("Select an earlier node.");
              source.value = data.source;
              fillVariants();
              selectSource(data.path,data.header);
              editTarget(field);
              apply();
            } catch (error) { message.textContent = error.message; }
          });
          return button;
        })
      ])));
      if (!right.children.length) right.append(note(item.request.length || requestExample.length
        ? "No request fields match the current filter."
        : "No request fields declared. For an endpoint without input this is normal. Otherwise add a request example or enter a target pointer."));
    }
    function updateSummary() {
      list.replaceChildren(...mappings.map(mapping => el("div", {class:"row"}, [
        btn(mapping.location + (A.pointer(mapping.path) || " (root)") + " · " + (mapping.kind === "response"
          ? "Step "+stepNumbers.get(mapping.source)+" → "+(mapping.sourceHeader ? "header "+mapping.sourceHeader : A.pointer(mapping.sourcePath) || "(entire response)")
          : mapping.kind), () => editTarget(mapping, false)),
        btn("Remove", () => {
          mappings.splice(mappings.indexOf(mapping), 1);
          updateSummary();
        }, {"aria-label":"Remove " + mapping.location + A.pointer(mapping.path)})
      ])));
      updateTrees();
      try {
        const result = A.request({...node,mappings,requestExample,...(hasBodyMappings() ? {soapRequestXml:undefined} : {})}, item, new Map(), true);
        preview.textContent = A.pretty({url:result.url, headers:result.headers, body:result.body, warnings:result.warnings});
      } catch (error) { preview.textContent = error instanceof TypeError ? "Invalid request configuration." : error.message; }
    }
    function apply() {
      if (kind.value === "response" && !earlier.some(item => item.id === source.value)) throw Error("Connect an earlier response node first.");
      const mapping = {location:location.value, path:A.parsePath(target.value), kind:kind.value, prefix:!bearer.label.hidden && bearer.control.checked};
      if (kind.value === "manual") {
        try { mapping.value = A.parse(value.value); } catch { throw Error("Enter a valid JSON value. Quote strings."); }
      }
      if (kind.value === "response") {
        mapping.source = source.value;
        if (responsePart.value === "header") mapping.sourceHeader = sourceHeader.value.trim();
        else mapping.sourcePath = A.parsePath(sourcePath.value, true);
      }
      const clean = A.normalizeMapping(mapping);
      const documented = A.targetField(item,clean);
      if (clean.kind !== "omit" && (documented?.unsupported || documented?.format === "binary")) throw Error("This field is inspection only; its wire format is not supported.");
      const next = A.upsertMapping(mappings,clean);
      mappings.splice(0, mappings.length, ...next);
      pickedSource = false;
      message.textContent = "";
      updateSummary();
    }
    source.onchange = () => {
      pickedSource = false;
      sourcePath.value = sourceHeader.value = "";
      kind.value = "manual";
      fillVariants();
      toggleFields();
      updateTrees();
    };
    responsePart.onchange = () => { if (earlier.length) kind.value = "response"; toggleFields(); updateTrees(); };
    variants.onchange = () => {
      pickedSource = false;
      sourcePath.value = sourceHeader.value = "";
      kind.value = "manual";
      toggleFields();
      updateTrees();
    };
    search.oninput = updateTrees;
    filter.onchange = updateTrees;
    kind.onchange = () => { pickedSource = kind.value === "response"; toggleFields(); };
    sourcePath.oninput = sourceHeader.oninput = () => { pickedSource = kind.value === "response"; };
    location.onchange = toggleFields;
    sampleInput.onchange = async () => {
      const file = sampleInput.files[0];
      sampleInput.value = "";
      if (!file) return;
      try {
        if (file.size > A.limits.import) throw Error("The example exceeds the 5 MiB limit.");
        applySample(await file.text());
      } catch (error) { message.textContent = error.message; }
    };
    toggleFields();
    fillVariants();
    updateSummary();
    const content = el("div", {class:"stack"}, [
      note(earlier.length ? "Choose any earlier connected node, then select or drag its response field onto a request target. Choose Current node to inspect its own response contract." : "Configure manual request values and inspect this operation's documented response. Connect nodes to enable response mapping."),
      item.requestSchemaUnavailable ? note("WSDL request schema unavailable. Update the WSDL to resolve external XSDs or add a request XML example.",true) : null,
      el("div", {class:"row"}, [search, filter]),
      el("div", {class:"two"}, [
        el("section", {class:"stack"}, [el("h3", {text:"Response fields"}), sourceOptions, left,
          el("details",{open:true},[el("summary",{text:"Response body preview"}),responseNotice,responsePreview])]),
        el("section", {class:"stack"}, [el("h3", {text:"Request fields"}), loadRequest, right])
      ]),
      samplePanel,
      node.soapRequestXml ? note("This node uses a saved XML request. Header-only mappings preserve it; adding body mappings requires explicitly replacing it.",true) : null,
      node.soapRequestXml ? replaceXml.label : null,
      el("div", {class:"two"}, [field("Target location", location), field("Target JSON pointer", target)]),
      field("Source", kind), responseField, headerField, valueField, bearer.label,
      note('Array source examples: /accounts/0/id or /accounts/[type="CHECKING"]/id. Use an empty pointer for the entire JSON value.'),
      btn("Apply Field Mapping", () => { try { apply(); } catch (error) { message.textContent = error.message; } }),
      message, list,
      el("details", {}, [el("summary", {text:"Request preview"}), preview])
    ]);
    modal("Configure Mapping · " + node.method + " " + operationLabel(item), content, [{text:"Save Mappings", primary:true, action:() => {
      if (node.soapRequestXml && hasBodyMappings()) {
        if (!replaceXml.control.checked) throw Error("Confirm replacing the saved XML before saving body mappings.");
        delete node.soapRequestXml;
      }
      node.mappings = mappings;
      node.requestExample = requestExample;
      changed();
      dialog.close();
      renderDetails();
    }}]);
  }
  function renderViewer() {
    const root = $("viewer");
    const step = report?.steps.find(step => step.id === currentStep);
    if (!step) {
      root.className = "muted";
      root.textContent = "Run a flow or import a report to inspect requests and responses.";
      return;
    }
    root.className = "stack";
    const search = input(viewerOptions.search, {type:"search", placeholder:"Find in details…", "aria-label":"Search execution details"});
    const mode = btn(viewerOptions.raw ? "Pretty JSON" : "Raw JSON", () => { viewerOptions.raw = !viewerOptions.raw; renderViewer(); });
    const expand = btn(viewerOptions.expanded ? "Collapse All" : "Expand All", () => {
      viewerOptions.expanded = !viewerOptions.expanded;
      renderViewer();
    });
    const formatted = value => viewerOptions.raw ? JSON.stringify(value) : A.pretty(value);
    const payload = el("div", {class:"stack"});
    const copy = btn("Copy Details", handle(async () => {
      const value = formatted(step);
      if (navigator.clipboard) {
        try { await navigator.clipboard.writeText(value); notify("Execution details copied."); return; }
        catch { /* File URLs may not have clipboard permission. */ }
      }
      const content = textarea(value, {readonly:true, rows:12, "aria-label":"Copy execution details"});
      content.style.width = "100%";
      modal("Copy execution details", content);
      content.select();
    }));
    const blocks = [];
    const sections = [];
    for (const [label, value] of [["Request",step.request],["Response",step.response]]) {
      if (step.operation && !viewerOptions.raw && typeof value?.body === "string") {
        const {body,...metadata} = value;
        sections.push([label,metadata],[label + " XML",body,true]);
      } else sections.push([label,value]);
    }
    sections.push(["Mappings",step.mappings],["Warnings",step.warnings]);
    for (const [label, value, xml] of sections) {
      if (value === undefined || Array.isArray(value) && value.length === 0) continue;
      const text = xml ? value : formatted(value);
      const pre = el("pre", {text});
      const details = el("details", {open:viewerOptions.expanded}, [el("summary", {text:label}),pre]);
      payload.append(details);
      blocks.push({text,pre,details});
    }
    function highlight() {
      const query = search.value.toLowerCase();
      for (const {text, pre, details} of blocks) {
        const textLower = text.toLowerCase();
        let cursor = 0, found = query ? textLower.indexOf(query) : -1, count = 0;
        const pieces = [];
        details.hidden = Boolean(query) && found === -1;
        while (found !== -1 && count < 250) {
          pieces.push(text.slice(cursor, found), el("mark", {text:text.slice(found, found + query.length)}));
          cursor = found + query.length;
          found = textLower.indexOf(query, cursor);
          count++;
        }
        pre.replaceChildren(...pieces, text.slice(cursor));
      }
    }
    search.oninput = () => { viewerOptions.search = search.value; highlight(); };
    root.replaceChildren(
      el("div", {class:"row"}, [methodTag(step.method), el("code", {text:step.operation || step.path}), el("strong", {class:step.status,text:step.status}), step.response ? el("span", {text:"HTTP " + step.response.httpStatus}) : null, Number.isFinite(step.milliseconds) ? el("span", {text:step.milliseconds + " ms"}) : null]),
      step.error ? note(step.error, true) : "",
      el("div", {class:"row"}, [search,mode,expand,copy]),
      payload
    );
    highlight();
  }
  function renderResults() {
    const root = $("steps");
    root.replaceChildren();
    if (report) {
      if (!report.steps.some(step => step.id === currentStep)) currentStep = report.steps[0]?.id;
      root.append(...report.steps.map((step, index) => btn("", () => {
        currentStep = step.id;
        renderResults();
        [...root.children][index]?.focus();
      }, {class:"step" + (step.id === currentStep ? " active" : ""), "aria-pressed":String(step.id === currentStep)})));
      report.steps.forEach((step, index) => root.children[index].append(
        el("span", {text:(index + 1) + ". " + step.method + " " + (step.operation || step.path)}),
        el("span", {class:step.status,text:step.status})
      ));
      const completed = report.steps.filter(step => !["Pending","Running"].includes(step.status));
      const failures = completed.filter(step => step.status === "Failed").length;
      const skipped = completed.filter(step => step.status === "Skipped").length;
      const cancelled = completed.filter(step => step.status === "Cancelled").length;
      $("execution-summary").textContent = completed.length + "/" + report.steps.length + " finished" +
        (failures ? " · " + failures + " failed" : "") + (skipped ? " · " + skipped + " skipped" : "") + (cancelled ? " · " + cancelled + " cancelled" : "");
    } else {
      root.append(note("Steps appear here during execution."));
      $("execution-summary").textContent = "No run yet";
    }
    renderViewer();
    refreshCanvasStatuses();
  }
  function render() { refreshControls(); renderLibrary(); renderCanvas(); renderDetails(); renderResults(); }
  function openRun() {
    const transportMode = A.getTransportMode();
    const {flow:snapshot, index} = A.normalizeFlow(flow);
    const steps = A.chain(snapshot);
    const getEndpoint = node => A.findEndpoint(index,node);
    const destinations = new Set();
    for (const node of steps) {
      const item = getEndpoint(node);
      if (!item) throw Error(node.method + " " + node.path + " is no longer in its API definition. Update the definition or replace the node.");
      if (!item.baseUrl) throw Error("No usable HTTP(S) server for " + item.method + " " + item.path + ". Check the API definition.");
      destinations.add(item.baseUrl);
      for (const field of item.request.filter(field => field.location === "path" && field.required)) {
        if (!node.mappings.some(mapping => mapping.location === "path" && mapping.kind !== "omit" && A.pointer(mapping.path) === A.pointer(field.path))) {
          throw Error(node.method + " " + node.path + " needs a mapping for path parameter " + field.path[0] + ".");
        }
      }
    }
    const stop = checkbox("Stop on Error", snapshot.settings.stopOnError);
    const timeout = input(String(snapshot.settings.timeout), {type:"number", min:100, max:120000, step:1});
    modal("Review Run", el("div", {class:"fields"}, [
      note("This flow will send " + steps.length + " request(s) in dependency order. A joined node runs once after all its incoming steps finish."),
      el("ol",{},steps.map(node => el("li",{text:node.method+" "+operationLabel(getEndpoint(node),node.path)}))),
      note("Transport: "+(transportMode === "proxy" ? "Local .NET proxy" : "Direct browser fetch")),
      note("API base URLs:"),
      el("ul", {}, [...destinations].map(url => el("li", {text:url}))),
      transportMode === "direct" && [...destinations].some(url=>A.mixedContentRisk(url)) ? note("One or more HTTP servers may be blocked by this HTTPS page. Close this dialog and change the relevant node's Server Address to a supported HTTPS URL.",true) : null,
      stop.label, field("Step timeout (milliseconds)", timeout)
    ]), [{text:"Run Flow", primary:true, action:() => {
      if (session) return;
      const milliseconds = timeout.valueAsNumber;
      if (!Number.isInteger(milliseconds) || milliseconds < 100 || milliseconds > 120000) throw Error("Timeout must be a whole number between 100 and 120000 ms.");
      snapshot.settings = {timeout:milliseconds, stopOnError:stop.control.checked};
      if (flow.settings.timeout !== milliseconds || flow.settings.stopOnError !== stop.control.checked) {
        flow.settings = {...snapshot.settings};
        changed();
      }
      dialog.close();
      const run = {cancelled:false,controller:null,transportMode};
      session = run;
      report = canvasReport = mappingReport = null;
      currentStep = "";
      viewerOptions = {search:"",raw:false,expanded:true};
      notify("");
      render();
      void A.execute(snapshot, steps, getEndpoint, run, result => {
        report = canvasReport = mappingReport = result;
        renderResults();
      }).catch(() => notify("Execution could not finish. Available step results were retained.", true)).finally(() => {
        session = null;
        render();
      });
    }}]);
  }
  $("transport-mode").onchange = () => {
    A.setTransportMode($("transport-mode").value);
    renderDetails();
    notify(A.getTransportMode() === "proxy" ? "Proxy mode: import and execution use the same-origin .NET host. Target access follows the local proxy settings." : "Direct mode: browser CORS and TLS restrictions apply.");
  };
  $("new").onclick = () => replaceWorkspace(() => reset());
  $("swagger").onclick = $("empty-import").onclick = handle(openApiImport);
  $("import").onclick = () => $("flow-file").click();
  $("save").onclick = handle(() => {
    A.saveFlow(flow);
    dirty = false;
    notify("Flow JSON downloaded.");
  });
  $("configure").onclick = () => {
    const node = nodeById(selected);
    if (!node || session) return;
    if (A.preceding(flow,node.id).length) openMapping(node);
    else openRequestData(node);
  };
  $("run").onclick = handle(openRun);
  $("cancel").onclick = () => {
    if (!session) return;
    session.cancelled = true;
    session.controller?.abort();
    refreshControls();
  };
  $("download").onclick = () => {
    if (!report || session) return;
    modal("Download Results", note("Choose a report format."),
      ["HTML","JSON","ZIP"].map(format => ({text:format,primary:format === "ZIP",action:() => {
        A.saveReport(report, format.toLowerCase());
        dialog.close();
      }})));
  };
  $("clear").onclick = () => {
    report = canvasReport = mappingReport = null;
    currentStep = "";
    renderResults();
    refreshControls();
  };
  $("zoom-in").onclick = () => setZoom(scale + .15);
  $("zoom-out").onclick = () => setZoom(scale - .15);
  $("zoom-reset").onclick = () => setZoom(1);
  $("endpoint-search").oninput = () => {
    searchOpen.clear();
    renderLibrary();
  };
  $("library-expand").onclick = () => setLibraryExpanded(true);
  $("library-collapse").onclick = () => setLibraryExpanded(false);
  $("flow-name").oninput = event => { flow.name = event.target.value; changed(); };
  $("flow-desc").oninput = event => { flow.description = event.target.value; changed(); };
  const documentSize = doc => new Blob([doc.wsdl ?? JSON.stringify(doc.spec)]).size;
  async function readApiDocument(url, existing, mode = A.getTransportMode()) {
    const requestedUrl = A.documentUrl(url).href;
    const others = flow.documents.filter(doc => doc !== existing);
    const remaining = Math.max(0, A.limits.import - others.reduce((sum,doc) => sum + documentSize(doc),0));
    if (others.some(doc => [doc.requestedUrl,doc.sourceUrl].includes(requestedUrl))) throw Error("This document URL is already imported.");
    const result = await A.loadApi(requestedUrl,remaining,mode);
    if (others.some(doc => doc.sourceUrl === result.sourceUrl)) throw Error("This document URL is already imported.");
    if (documentSize(result) > remaining) throw Error("The combined API documents exceed the 5 MiB workspace limit.");
    const source = new URL(result.sourceUrl);
    const title = result.spec?.info?.title;
    const doc = {id:existing?.id ?? A.id(), name:(typeof title === "string" && title.trim() || source.pathname.split("/").filter(Boolean).at(-1) || source.hostname).slice(0,200), requestedUrl, ...result};
    const api = A.inspect(doc);
    if (api.name) doc.name = api.name.slice(0,200);
    return {doc,api};
  }
  function removeApi(doc) {
    const nodes = new Set(flow.nodes.filter(node => node.doc === doc.id).map(node => node.id));
    function remove() {
      flow.documents = flow.documents.filter(item => item !== doc);
      apiIndex.delete(doc.id);
      for (const state of [libraryOpen,searchOpen]) for (const key of state.keys()) if (key.startsWith(doc.id+":")) state.delete(key);
      flow.nodes = flow.nodes.filter(node => !nodes.has(node.id));
      flow.links = flow.links.filter(link => !nodes.has(link.from) && !nodes.has(link.to));
      canvasReport = null;
      for (const node of nodes) samples.delete(node);
      invalidateCaptured(nodes);
      if (nodes.has(selected)) selected = "";
      if (nodes.has(from)) from = "";
      const removed = pruneMappings();
      changed();
      render();
      notify(doc.name + " removed." + (removed ? " Cleared " + removed + " unreachable response mapping(s)." : ""));
    }
    if (nodes.size) confirmAction("Remove API definition?", "This also removes " + nodes.size + " linked node(s), their connections, and any mappings that can no longer reach their source.", "Remove API", remove);
    else remove();
  }
  function openApiUpdate(doc) {
    const address = input(doc.requestedUrl || doc.sourceUrl || "", {type:"url", maxlength:4096});
    const status = el("p", {class:"muted",role:"status"});
    const transport = select([["direct","Direct browser"],["proxy",".NET proxy"]],A.getTransportMode());
    const workspace = flow;
    let loading = false;
    async function update() {
      if (loading) return;
      loading = true;
      address.readOnly = true;
      transport.disabled = true;
      status.textContent = "Fetching the latest API definition via "+transport.selectedOptions[0].textContent+"…";
      try {
        const {doc:updated,api} = await readApiDocument(address.value,doc,transport.value);
        const index = flow.documents.indexOf(doc);
        if (!address.isConnected || !dialog.open || workspace !== flow || index < 0 || session) return;
        const affected = flow.nodes.filter(node => node.doc === doc.id).map(node => [node,endpoint(node)]);
        flow.documents[index] = updated;
        apiIndex.set(doc.id,api);
        invalidateCaptured(new Set(affected.map(([node])=>node.id)));
        let missing = 0, changedMappings = 0;
        for (const [node,previous] of affected) {
          const current = endpoint(node);
          if (!current) { missing++; continue; }
          node.path = current.path;
          if (previous) {
            changedMappings += node.mappings.filter(mapping => mapping.kind !== "omit" &&
              A.targetField(previous,mapping) && !A.targetField(current,mapping)).length;
          }
        }
        changed();
        dialog.close();
        render();
        const issues = [missing && missing + " node(s) have unavailable operations.", changedMappings && changedMappings + " mapped request field(s) are no longer documented."].filter(Boolean);
        notify([updated.name + " updated.",...issues].join(" "),issues.length > 0);
      } finally {
        loading = false;
        address.readOnly = false;
        transport.disabled = false;
        status.textContent = "";
      }
    }
    modal("Update API definition", el("div", {class:"fields"}, [field("Document URL",address),
      field("Import transport",transport),status]),
      [{text:"Fetch Latest",primary:true,action:update}]);
  }
  function openApiImport() {
    if (flow.documents.length >= 20) throw Error("The workspace accepts up to 20 documents.");
    const addresses = textarea("", {placeholder:"https://api.example.com/openapi.json\nhttps://soap.example.com/service?wsdl", maxlength:81920, rows:5});
    const status = el("p", {class:"muted", role:"status"});
    const transport = select([["direct","Direct browser"],["proxy",".NET proxy"]],A.getTransportMode());
    const board = flow;
    let loading = false;
    async function importDocuments() {
      if (loading) return;
      const urls = [...new Set(addresses.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
      if (!urls.length) throw Error("Enter at least one document URL.");
      if (urls.length + flow.documents.length > 20) throw Error("The workspace accepts up to 20 documents.");
      const failures = [];
      let added = 0;
      loading = true;
      addresses.readOnly = true;
      transport.disabled = true;
      const mode = transport.value;
      try {
        for (const [index,url] of urls.entries()) {
          status.textContent = "Loading document " + (index + 1) + " of " + urls.length + "…";
          try {
            const {doc,api} = await readApiDocument(url,undefined,mode);
            if (!addresses.isConnected || !dialog.open || board !== flow || session) return;
            flow.documents.push(doc);
            apiIndex.set(doc.id, api);
            added++;
            changed();
            render();
          } catch (error) {
            if (!addresses.isConnected || !dialog.open || board !== flow || session) return;
            failures.push({url,message:error.message});
          }
        }
        if (added) notify(added + " API document(s) imported.");
        if (failures.length) {
          addresses.value = failures.map(failure => failure.url).join("\n");
          throw Error(failures.map(failure => failure.url + " — " + failure.message).join("\n"));
        }
        dialog.close();
      } finally {
        loading = false;
        addresses.readOnly = false;
        transport.disabled = false;
        status.textContent = "";
      }
    }
    modal("Import API URLs", el("div", {class:"fields"}, [
      field("Document URLs, one per line", addresses),
      field("Import transport",transport),
      note("Use direct links to Swagger/OpenAPI JSON or YAML documents, or SOAP WSDL documents. Select .NET proxy on the local host for endpoints blocked by browser CORS."),
      status
    ]), [{text:"Import APIs", primary:true, action:importDocuments}]);
  }
  $("import-results").onclick = () => $("results-file").click();
  $("results-file").onchange = handle(async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || session) return;
    const workspace = flow;
    const imported = await A.importReport(file);
    if (session || workspace !== flow) return;
    report = imported;
    canvasReport = null;
    currentStep = "";
    viewerOptions = {search:"",raw:false,expanded:true};
    renderResults();
    refreshControls();
    notify("Execution report imported: " + report.flow);
    $("steps").querySelector("button")?.focus();
  });
  $("flow-file").onchange = handle(async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || session) return;
    const {flow: imported, index, removedBindings} = A.normalizeFlow(await A.readFile(file));
    replaceWorkspace(() => {
      reset(imported, index);
      notify(removedBindings
        ? "Flow imported. Reconfigure " + removedBindings + " retired field binding(s) before running."
        : "Flow imported.");
    });
  });
  $("example").onclick = () => replaceWorkspace(() => {
    const {flow: example, index} = A.normalizeFlow(structuredClone(window.APIFlowExample));
    reset(example, index);
    changed();
    notify("Example loaded. Its API definitions use illustrative addresses.");
  });
  window.addEventListener("beforeunload", event => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = true;
  });
  render();
  void A.detectLocalProxy().then(available=>{
    if (available) {
      A.setTransportMode("proxy");
      $("transport-mode").value = "proxy";
      notify("Local .NET proxy detected. Import and execution default to proxy mode.");
    }
  }).finally(()=>{
    detectingProxy = false;
    renderDetails();
    refreshControls();
  });
})();
