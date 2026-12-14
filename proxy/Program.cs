const int Port = 5080;
// The frontend is ordinary MSBuild content, not an SDK static-web-assets manifest.
// Use the same dedicated asset directory for CLI, Visual Studio and published runs.
var staticRoot = Path.Combine(AppContext.BaseDirectory, "frontend");
if (!File.Exists(Path.Combine(staticRoot, "index.html")) ||
    !File.Exists(Path.Combine(staticRoot, "js", "app.js")) ||
    !File.Exists(Path.Combine(staticRoot, "css", "app.css")))
{
    throw new InvalidOperationException(
        $"APIFlow frontend files are missing from '{staticRoot}'. Clean and rebuild APIFlow.Proxy.csproj.");
}
var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory,
    WebRootPath = staticRoot
});
builder.WebHost.ConfigureKestrel(options =>
{
    options.ListenLocalhost(Port);
    options.Limits.MaxRequestBodySize = 1024 * 1024;
    options.Limits.MaxRequestHeadersTotalSize = 32 * 1024;
});
builder.Services.AddSingleton<ProxyTransport>();
var app = builder.Build();
// Fail on invalid allowlist configuration before accepting requests.
_ = app.Services.GetRequiredService<ProxyTransport>();

// The listener and Host/Origin checks protect this local-only tool from DNS rebinding and cross-site POSTs.
app.Use(async (context, next) =>
{
    var host = context.Request.Host;
    if (!(host.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase) ||
          host.Host == "127.0.0.1" || host.Host == "[::1]" || host.Host == "::1") ||
        host.Port != Port)
    {
        context.Response.StatusCode = 403;
        return;
    }
    context.Response.Headers["X-Content-Type-Options"] = "nosniff";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    if (context.Request.Path.StartsWithSegments("/api/proxy") && HttpMethods.IsPost(context.Request.Method))
    {
        var origin = context.Request.Headers["Origin"].ToString();
        var expected = $"{context.Request.Scheme}://{context.Request.Host}";
        var fetchSite = context.Request.Headers["Sec-Fetch-Site"].ToString();
        if (!string.Equals(origin, expected, StringComparison.OrdinalIgnoreCase) ||
            context.Request.Headers["X-APIFlow-Proxy"].ToString() != "1" ||
            (fetchSite.Length > 0 && fetchSite != "same-origin"))
        {
            context.Response.StatusCode = 403;
            return;
        }
        context.Response.Headers["Cache-Control"] = "no-store";
    }
    await next();
});
app.UseDefaultFiles();
app.UseStaticFiles();
app.MapGet("/api/proxy/status", () => Results.Json(new { available = true, service = "APIFlow.Proxy" }));
app.MapPost("/api/proxy", (ProxyRequest request, ProxyTransport proxy, HttpContext context) =>
    proxy.ForwardAsync(request, context.RequestAborted));
app.Run();
