# APIFlow

APIFlow builds and runs linear REST API flows in the browser. Import OpenAPI documents, connect operations, and map selected response fields into later requests.

## Open and build a flow

1. Open `index.html` in Chromium, Edge, or Firefox, or serve the repository as static files. The app requires no install step or account.
2. Select **Import Swagger** and choose one or more Swagger 2.0 or OpenAPI 3.x JSON/YAML files. Search by path, method, API name, tag, operation ID, summary, or description.
3. Drag endpoints onto the canvas or use the add buttons. Click an **Out** port and the next node’s **In** port to create a connection. Drag nodes to reposition them, or focus a node and use the arrow keys. Drag the background to pan.
4. Select a node and open **Configure Mapping**. Pick a previous node and response variant, then drag a response field onto a request field. For keyboard use, select the source, select the target, and apply the mapping. Select **Save Mappings** to keep the edits.
5. Set each API’s base URL under **Environment**. Configure normal headers, variables, authentication and timeout there. Enter credential values during **Run Flow**. Basic Auth takes `username:password`; an API key uses the configured header name.
6. Review the environment and target origins, then run. **Execution** shows technical HTTP and transport outcomes, with request and response details for each step. Report exports are available as HTML, JSON, and ZIP.

## Mapping

- Targets use JSON Pointers. An empty pointer targets the entire body. Use `/customer/id` for a nested field and `/Authorization` for an Authorization header. For a literal slash or tilde in a property name, use `~1` or `~0`.
- Use `/accounts/0/id` or `/accounts/[first]/id` to pick the first item. Use `/accounts/[type="CHECKING"]/id` when exactly one item must match. A missing or non-unique selection is reported.
- Manual inputs are JSON values. Enter `"text"` for a string. The values `null`, `false`, `0`, `""`, and an omitted field behave differently.
- Choose **Session secret** for sensitive values, including values stored under a domain-specific field name. Normal headers, environment variables, and manual values are included in flow files. The app masks common secret names and known session values in results. Review business data in flow and result exports before sharing.
- **Allow invalid inputs** permits missing required inputs and schema type mismatches for negative testing. Required path parameters still need valid values. In **Continue on Error** mode, later steps can consume available JSON from error responses. A later step without its mapped input is skipped.

## Save and reopen

**Save Flow** downloads a versioned JSON workspace including imported API definitions and mappings. **Import Flow** restores it. API definition examples are omitted from exported flow files where possible, and connection credentials must be re-entered. **Load example** opens an offline design using two synthetic API definitions. The same examples are in `examples/`; they contain no live service URL.

## Browser and scope

The target API must be reachable and allow the actual page origin, method, and request headers through CORS. A page opened with `file://` generally sends a `null` origin. If your API allows only named origins, use an approved static origin and configure CORS for it. Browser rules also apply to TLS, mixed content, credentials, and restricted headers. The results viewer shows only browser-accessible response headers and labels the constructed request. Redirects are stopped, and requests are never retried automatically. Cancellation and timeout cannot roll back a server-side operation.

The MVP supports JSON request bodies and JSON or text responses. Complex OpenAPI variants, external references, and unsupported parameter styles show import notes. Use documented supported inputs or manual mappings. Imports are limited to 5 MiB, responses to 768 KiB each, requests to 512 KiB each, and captured execution data to 8 MiB in total. Truncated responses are flagged and cannot supply source fields. **Clear Results**, a new run, or closing the page clears execution state.

Local dependencies and their licenses are included under `vendor/`: js-yaml for YAML and fflate for ZIP files.
