# APIFlow

APIFlow builds and runs directed acyclic REST and SOAP workflows in the browser, including branches and joins. Import Swagger, OpenAPI and WSDL documents by URL, connect operations, and map selected response fields into later requests.

## Open and build a flow

1. Open `index.html` in Chromium, Edge, or Firefox, or serve the repository as static files. The app requires no install step or account.
2. Select **Import API URL** and paste direct Swagger 2.0 or OpenAPI 3.x JSON/YAML and SOAP WSDL URLs, one per line. A failed URL stays in the dialog while successful documents appear in the API Library. Search by path, method, API name, tag, operation ID, summary, or description. The API Library uses collapsible API and endpoint groups (HTTP method for REST, SOAP version for SOAP). Counts show the number of endpoints. Expand or collapse all using the toolbar; search opens matching groups automatically and clearing search restores your previous expansion state.
3. Drag endpoints onto the canvas or use the add buttons. Click an **Out** port and another node’s **In** port to create a connection. Repeat to add multiple inputs or outputs to a node. Port labels show connection counts; the inspector lists connections and allows individual removal. Duplicate connections and cycles are blocked. Drag nodes to reposition them, or focus a node and use the arrow keys. Drag the background to pan.
4. Select the first node and choose **Enter Request Data** to enter path, query, header and body JSON values in one screen. Use the schema template if needed, replace its placeholders with real values, then save. For later nodes, open **Configure Mapping**, choose any earlier connected node (for example step 1 when mapping step 3), and drag a response field onto a request field. For keyboard use, select the source, select the target, and apply the mapping. Select **Save Mappings** to keep the edits.
5. Add any required headers as mappings. For example, set the `/Authorization` header to a manual JSON string or use **Add Bearer prefix** with a token from an earlier response.
6. Select **Run Flow** to review the base URLs and set the timeout and error behavior. Canvas arrows point from the source to the destination; the incoming connection of a running step is dashed and animated, successful steps are green, failed steps are red, and skipped/cancelled steps are grey. The first node has no incoming connection, so its border shows its status. **Execution** shows technical HTTP and transport outcomes, with request and response details for each step. Use **Download Results** to export HTML, JSON or ZIP. Use **Import Results** to reopen these files in **Execution** without running the flow or replacing the current canvas.

## Manage API definitions

Use **Update** in the API Library to fetch a definition again or replace its URL. Existing nodes and mappings stay on the canvas. If an operation disappears, its node remains visible and blocks execution until the definition is restored or the node is replaced. A failed fetch leaves the previous definition available. **Remove** deletes the API from the workspace and asks for confirmation when it is used by flow nodes.

## Mapping

- A node can receive multiple inputs and map from every connected ancestor. Independent start nodes accept manual request values. The workflow executes sequentially in stable dependency order, running each node exactly once after all predecessors finish. Multiple roots and branches are allowed; disconnected components must be connected before execution. Stop on Error halts the remaining workflow; Continue on Error allows later nodes with available inputs to run. No parallel execution is performed.

- When a contract omits fields, use **Add Request Example** or **Add Response Example**. Paste JSON for REST or an XML envelope or body element for SOAP. Samples supply field paths; they do not fill values automatically.
- OpenAPI JSON examples and alternatives appear in the mapping trees. After a run, **Captured response** exposes fields from the selected earlier step when its body is available. When a request example is saved with the flow, only the inferred field paths and types are saved.
- Targets use JSON Pointers. An empty pointer targets the entire body. Use `/customer/id` for a nested field and `/Authorization` for an Authorization header. For a literal slash or tilde in a property name, use `~1` or `~0`.
- Use `/accounts/0/id` or `/accounts/[first]/id` to pick the first item. Use `/accounts/[type="CHECKING"]/id` when exactly one item must match. A missing or non-unique selection is reported.
- To map an HTTP response header, select the earlier node and **Headers**. Choose a documented or previously observed header, or type its name. Header names are case-insensitive and values map as strings. The browser must expose the header through CORS.
- Manual inputs are JSON values. Enter `"text"` for a string. The values `null`, `false`, `0`, `""`, and an omitted field behave differently.
- Flow JSON includes manual values and API definitions. Execution details and report exports display captured request and response values as received or sent.
- **Allow invalid inputs** permits missing required inputs and schema type mismatches for negative testing. Required path parameters still need valid values. In **Continue on Error** mode, later steps can consume available JSON from error responses. A later step without its mapped input is skipped.

## Save and reopen

**Save Flow** downloads a versioned JSON workspace including imported API definitions and mappings. **Import Flow** restores it. URL-imported definitions retain their source URL so relative servers still resolve after reopening. Older flow files retain their layout and supported mappings. Reconfigure retired variable or session-secret bindings as manual or response mappings. **Load example** opens an offline design using illustrative API addresses. The same examples are in `examples/`.

## SOAP

For a start SOAP node, **Enter Request Data** opens a formatted XML envelope generated from the selected WSDL binding. Edit it directly or paste a standalone request element; the editor validates XML syntax, SOAP version and operation namespace. Saved XML (including attributes and SOAP headers) is retained in flow JSON and sent as XML without JSON conversion. Additional HTTP headers are edited separately. Body field mappings and raw XML are mutually exclusive; explicitly replace the saved XML in Configure Mapping to switch to body field mappings. XML validation is structural, not full XSD validation. Re-fetch older WSDL imports using Update to resolve accessible XSD includes.

APIFlow reads WSDL 1.1 document/literal bindings for SOAP 1.1 and 1.2. It uses the service port address and operation action from the WSDL. Use a self-contained WSDL URL with inline definitions and schemas, such as a `?singleWsdl` URL when the service exposes one. Same-origin XSD imports and includes are expanded when accessible through CORS, within depth, count, time and document size limits. Unresolved dependencies and external WSDL imports are reported in the API Library. Inherited complex types, nested element groups and simple-type restrictions are expanded; XML attributes and complex group ordering still require manual review.

Map fields inside the SOAP body wrapper. For example, map the target `/id` to populate the `id` element inside the operation's request element. Response mappings also start inside the SOAP body wrapper. Execution shows the actual request and response XML. A SOAP Fault marks the step as failed even when the HTTP status is 200.

## API addresses

OpenAPI uses the first operation server, then the first path server, then the first document server. Server variables use their declared defaults. Relative URLs resolve against the fetched document URL, and the default server path is `/`.

Swagger 2.0 combines the declared scheme, host, and base path. Missing scheme and host come from the document URL, and an omitted base path defaults to `/`.

## Browser and scope

In direct browser mode, the document URL and target API must be reachable and allow the actual page origin, method, and request headers through CORS. A page opened with `file://` generally sends a `null` origin. If your API allows only named origins, use an approved static origin and configure CORS for it. Browser rules also apply to TLS, mixed content, credentials, and restricted headers. The results viewer shows only browser-accessible response headers and labels the constructed request. API request redirects are stopped, and requests are never retried automatically. Cancellation and timeout cannot roll back a server-side operation.

REST supports JSON, URL-encoded form and scalar multipart request bodies, plus JSON and raw text responses. File/binary upload and REST XML request serialization are not supported. Raw text responses can be mapped as an entire body; XML field-level mapping is supported for SOAP. SOAP supports XML request and response envelopes. Complex OpenAPI variants, external references, and unsupported parameter styles show import notes. Use documented supported inputs or manual mappings. API and flow imports are limited to 5 MiB, report imports to 64 MiB, responses to 768 KiB each, requests to 512 KiB each, and captured execution data to 8 MiB in total. Truncated responses show captured text and cannot supply source fields. **Clear Results**, a new run, or closing the page clears execution state.

Local dependencies and their licenses are included under `vendor/`: js-yaml for YAML and fflate for ZIP files.

### Petstore JSON mapping notes

OpenAPI 3.1 and Swagger 2.0 Petstore contracts are regression references. JSON response variants are preferred for structured mapping; a captured response exposes actual array indices. Dynamic dictionary keys can be entered explicitly (e.g. /available for inventory, when present). Undocumented responses are not synthesized. A response with no body has no body fields. JSON examples inconsistent with declared shapes are ignored. Existing manual array/body mappings can be split when mapping a child; existing sibling data is retained. Binary and REST XML request bodies remain inspection-only.

### Browser fetch failures

The imported API contract URL and the execution server URL are different. Both public Petstore regression documents declare `http://petstore.swagger.io/v2`, which may be blocked from an HTTPS page. Select a node → **Server Address** → **Use HTTPS** (only if the actual service supports HTTPS) → **Save Server Address**. Optionally apply to other existing nodes in the same API with the same documented server. For SOAP use the full service URL, not the WSDL URL. The override is stored in flow JSON, and the run review lists actual destinations. CORS must be allowed by the server; inspect browser Console and Network/OPTIONS. Redirects remain blocked for execution, and no-cors is not used because mapping requires a readable response. The optional local proxy below is available when browser CORS prevents execution.

## Optional local .NET 10 proxy

The original static mode remains available. To use the proxy, install the .NET 10 SDK and run from the repository root:

```sh
dotnet run --project proxy/APIFlow.Proxy.csproj
```

Open **http://localhost:5080**, the local .NET host is detected automatically and **.NET proxy** is selected by default; import/run the flow as usual. The same transport is used for API definition URLs, same-origin XSD imports and execution. Select **Direct browser** to return to the static behavior. Transport selection is session-only; imported flow files cannot change it. The proxy blocks redirects for both imports and execution: configure and use the final destination URL. No automatic fallback or retry occurs.

Configure `proxy/appsettings.json` before starting. The shipped local development profile enables `AllowAnyOrigin`, `AllowHttp`, `AllowHttps` and `AllowPrivateNetwork`; HTTP(S) application endpoints on public and RFC1918/IPv6 ULA private networks can be reached without editing the origin list. `AllowLoopback` defaults to false; enable it explicitly if testing another local service. To restore strict per-origin/method access set `AllowAnyOrigin` to false and configure `AllowedOrigins`. To restrict private network access set `AllowPrivateNetwork` to false (explicit per-origin `AllowedPrivateAddresses` remain exceptions). Changes require restarting the proxy. Prefer HTTPS and never send secrets to unencrypted services. Link-local, metadata and other special-use destinations remain blocked. DNS is resolved once and connections use checked IPs only. DNS, policy rejection, TCP and TLS failures have distinct messages. Redirects, system proxies, ambient credentials and cookie jars are disabled. TLS validation stays enabled. This is a single-user local development tool: the server binds only to localhost and accepts same-origin proxy POST requests. Never expose this permissive profile through a reverse proxy or port forwarding; shared use requires authentication, authorization and network-level egress controls.

The proxy forwards request bytes (JSON, SOAP 1.1/1.2, URL-encoded form and scalar multipart), returns upstream HTTP status, headers and bounded response bytes in a JSON envelope, and preserves existing mapping and reports. It does not persist flow or report data. Request body limit 512 KiB, response capture 768 KiB (definition import up to 5 MiB), concurrent upstream requests limited to four, server timeout 120 seconds maximum; browser timeouts and cancellation still apply. Proxy mode does not guarantee that a retired SOAP service exists or that the target accepts your credentials. Do not use real production secrets in downloaded flows/results.

### Request / Response Contract and mapping previews

Select any node → **Request / Response Contract** to inspect the request template and every documented response, even before connecting or running nodes. Mapping includes the current node's response as preview-only and all earlier connected nodes as sources. The response preview distinguishes generated contract examples, saved user examples and actual captured responses. User response example fields (including bounded scalar sample values) persist in flow JSON but are never substituted for live values during execution. Missing REST response schemas are not guessed; bodyless HTTP statuses are distinct from undocumented responses. If a WSDL depends on an unavailable XSD, update the WSDL or supply real XML examples. REST non-JSON media remains raw-only and binary uploads remain unsupported.

The browser regression page is `examples/contract-regression.html` (local .NET host: http://localhost:5080/examples/contract-regression.html). It imports the four public contracts, expands DNE's external XSD through the selected transport, verifies 52 operation schemas, generates request and documented response examples, and parses generated SOAP responses. It performs no live service operations. The expected coverage is 48 operations with request fields (4 require none) and 29 with documented structured response schemas; 23 REST operations have no documented structured response. Captured mapping data remains available after reconnecting nodes and is separate from imported result files; clearing results, changing the API/server, or starting a new run invalidates the relevant capture.

### Fix startup errors after updating the .NET proxy

The proxy copies only frontend assets (index.html, js, css, vendor and examples) to the dedicated `frontend/` folder in the build/publish output. ASP.NET Core uses that folder as its explicit web root; the SDK static-web-assets pipeline is disabled. No source `proxy/wwwroot` folder or manual asset duplication is needed. The repository root itself is never served as static content.

If upgrading from the earlier proxy version, stop the application and remove stale build artifacts before running again. From the repository root in PowerShell:

```powershell
Remove-Item -Recurse -Force proxy/bin, proxy/obj -ErrorAction SilentlyContinue
dotnet run --project proxy/APIFlow.Proxy.csproj
```

In Visual Studio, close the running app, clean/rebuild the project, and if an old static-web-assets manifest remains, delete `proxy/bin` and `proxy/obj` and rebuild. Launch http://localhost:5080. Startup explicitly checks for the copied frontend files and reports their expected directory if missing.

API import and Update dialogs expose their own transport selection. The selected transport stays fixed for the entire document and its XSD dependencies. The global toolbar still controls flow execution. On localhost port 5080 the app checks the local proxy status before enabling import/run; static hosting defaults to Direct browser. Import diagnostics identify the selected transport, timeout, HTTP status, HTML/login response, empty response or proxy error. Proxy redirects are not followed automatically; enter the final document URL (shown without its query string when available). No network fallback or automatic retry is performed.
