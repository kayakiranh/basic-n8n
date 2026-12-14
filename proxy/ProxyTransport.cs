using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text;

public sealed record ProxyRequest(string? Url, string? Method, Dictionary<string,string>? Headers,
    string? BodyBase64, int Maximum);
public sealed class OriginRule
{
    public string Origin { get; set; } = "";
    public string[] Methods { get; set; } = [];
    public string[] AllowedPrivateAddresses { get; set; } = [];
}

public sealed class ProxyTransport : IDisposable
{
    private const int RequestLimit = 512 * 1024;
    private const int ImportLimit = 5 * 1024 * 1024;
    private static readonly HashSet<string> Methods = new(StringComparer.Ordinal)
        { "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS" };
    private static readonly HashSet<string> ForbiddenHeaders = new(StringComparer.OrdinalIgnoreCase)
        { "host", "connection", "content-length", "transfer-encoding", "upgrade", "te", "trailer",
          "keep-alive", "proxy-connection", "proxy-authorization", "cookie", "cookie2", "origin",
          "referer", "expect", "accept-encoding", "forwarded", "via", "x-forwarded-for",
          "x-forwarded-host", "x-forwarded-proto" };
    private readonly bool _allowAnyOrigin;
    private readonly bool _allowHttp;
    private readonly bool _allowHttps;
    private readonly bool _allowPrivateNetwork;
    private readonly bool _allowLoopback;
    private readonly Dictionary<string, OriginRule> _rules = new(StringComparer.OrdinalIgnoreCase);

    private sealed class DestinationException(int status, string message, Exception? inner = null)
        : IOException(message, inner)
    {
        public int Status { get; } = status;
    }

    private static DestinationException? FindDestinationError(Exception exception)
    {
        for (Exception? current = exception; current is not null; current = current.InnerException)
            if (current is DestinationException destination) return destination;
        return null;
    }
    private readonly SemaphoreSlim _slots = new(4,4);
    private readonly HttpClient _client;

    public ProxyTransport(IConfiguration configuration)
    {
        var policy = configuration.GetSection("Proxy");
        _allowAnyOrigin = policy.GetValue("AllowAnyOrigin", false);
        _allowHttp = policy.GetValue("AllowHttp", true);
        _allowHttps = policy.GetValue("AllowHttps", true);
        _allowPrivateNetwork = policy.GetValue("AllowPrivateNetwork", false);
        _allowLoopback = policy.GetValue("AllowLoopback", false);
        foreach (var rule in policy.GetSection("AllowedOrigins").Get<OriginRule[]>() ?? [])
        {
            if (!TryTarget(rule.Origin, out var origin) || origin.AbsolutePath != "/" ||
                !string.IsNullOrEmpty(origin.Query) || rule.Methods.Length == 0 ||
                rule.Methods.Any(method => !Methods.Contains(method)) ||
                rule.AllowedPrivateAddresses.Any(ip => !IPAddress.TryParse(ip, out var address) || !IsPrivate(address)))
                throw new InvalidOperationException("Invalid Proxy:AllowedOrigins configuration.");
            if (!_rules.TryAdd(Origin(origin),rule)) throw new InvalidOperationException("Duplicate proxy origin.");
        }
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseProxy = false, UseCookies = false,
            Credentials = null, AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate | DecompressionMethods.Brotli,
            ConnectTimeout = TimeSpan.FromSeconds(15), PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            MaxResponseHeadersLength = 32, MaxConnectionsPerServer = 4, ConnectCallback = ConnectCheckedAsync
        };
        _client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
    }
    private static string Origin(Uri uri) => uri.GetLeftPart(UriPartial.Authority);
    private static bool TryTarget(string? value, out Uri uri)
    {
        uri = null!;
        if (value is null || value.Length > 8192 || !Uri.TryCreate(value, UriKind.Absolute, out var parsed) ||
            (parsed.Scheme != Uri.UriSchemeHttp && parsed.Scheme != Uri.UriSchemeHttps) ||
            parsed.UserInfo.Length > 0 || parsed.Fragment.Length > 0 || parsed.Host.Length == 0 ||
            parsed.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6)) return false;
        uri = parsed;
        return true;
    }
    private static IPAddress Normalize(IPAddress address) => address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
    private static bool IsPrivate(IPAddress address)
    {
        address = Normalize(address);
        var b = address.GetAddressBytes();
        return address.AddressFamily == AddressFamily.InterNetwork ?
            b[0] == 10 || b[0] == 172 && b[1] is >= 16 and <= 31 || b[0] == 192 && b[1] == 168 :
            address.AddressFamily == AddressFamily.InterNetworkV6 && (b[0] & 0xfe) == 0xfc;
    }
    private static bool IsPublic(IPAddress address)
    {
        address = Normalize(address);
        if (IPAddress.IsLoopback(address) || IsPrivate(address) || address.Equals(IPAddress.Parse("168.63.129.16"))) return false;
        var b = address.GetAddressBytes();
        if (address.AddressFamily == AddressFamily.InterNetwork)
            return b[0] is > 0 and < 224 && b[0] != 127 && !(b[0] == 169 && b[1] == 254) &&
                !(b[0] == 100 && b[1] is >= 64 and <= 127) &&
                !(b[0] == 192 && b[1] == 0) && !(b[0] == 192 && b[1] == 88 && b[2] == 99) &&
                !(b[0] == 198 && b[1] is 18 or 19) && !(b[0] == 198 && b[1] == 51 && b[2] == 100) &&
                !(b[0] == 203 && b[1] == 0 && b[2] == 113);
        // Only global-unicast IPv6, excluding documentation and transition/special-use prefixes.
        return address.AddressFamily == AddressFamily.InterNetworkV6 && (b[0] & 0xe0) == 0x20 &&
            !(b[0] == 0x20 && b[1] == 0x01 && (b[2] < 2 || b[2] == 0x0d && b[3] == 0xb8)) &&
            !(b[0] == 0x20 && b[1] == 0x02) && !(b[0] == 0x3f && b[1] == 0xff);
    }
    private bool TargetAllowed(Uri target, string method, out OriginRule? rule)
    {
        _rules.TryGetValue(Origin(target), out rule);
        if (target.Scheme == Uri.UriSchemeHttp && !_allowHttp ||
            target.Scheme == Uri.UriSchemeHttps && !_allowHttps) return false;
        return _allowAnyOrigin || rule is not null && rule.Methods.Contains(method, StringComparer.Ordinal);
    }

    private bool AllowedAddress(IPAddress address, OriginRule? rule)
    {
        address = Normalize(address);
        // Block known cloud platform addresses even when private network access is enabled.
        if (address.Equals(IPAddress.Parse("168.63.129.16")) ||
            address.Equals(IPAddress.Parse("fd00:ec2::254")) ||
            address.Equals(IPAddress.Parse("fd20:ce::254"))) return false;
        if (IPAddress.IsLoopback(address)) return _allowLoopback;
        // Link-local, multicast and other special-use addresses stay blocked.
        if (IsPublic(address)) return true;
        if (!IsPrivate(address)) return false;
        return _allowPrivateNetwork || (rule?.AllowedPrivateAddresses.Any(ip =>
            IPAddress.TryParse(ip, out var allowed) && Normalize(allowed).Equals(address)) ?? false);
    }

    private async ValueTask<Stream> ConnectCheckedAsync(SocketsHttpConnectionContext context, CancellationToken token)
    {
        var uri = context.InitialRequestMessage.RequestUri;
        if (uri is null || !TargetAllowed(uri, context.InitialRequestMessage.Method.Method, out var rule))
            throw new DestinationException(403, "Destination is not permitted by the proxy policy.");
        IPAddress[] addresses;
        try
        {
            addresses = await Dns.GetHostAddressesAsync(context.DnsEndPoint.Host, token);
        }
        catch (SocketException ex)
        {
            throw new DestinationException(502, $"DNS resolution failed for {context.DnsEndPoint.Host} ({ex.SocketErrorCode}). Check the hostname, VPN and DNS.", ex);
        }
        if (addresses.Length == 0)
            throw new DestinationException(502, $"DNS returned no IP addresses for {context.DnsEndPoint.Host}.");
        // Connect directly to a checked IP. Never re-resolve a hostname in the socket.
        var allowed = addresses.Select(Normalize).Distinct().Where(address => AllowedAddress(address, rule)).ToArray();
        if (allowed.Length == 0)
            throw new DestinationException(403, $"DNS resolved {context.DnsEndPoint.Host} to blocked address(es): {string.Join(", ", addresses.Select(ip => ip.ToString()))}. Check private-network/loopback settings. Link-local and special-use destinations remain blocked.");
        SocketException? lastError = null;
        foreach (var address in allowed)
        {
            token.ThrowIfCancellationRequested();
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
            try
            {
                await socket.ConnectAsync(new IPEndPoint(address, context.DnsEndPoint.Port), token);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (SocketException ex) { lastError = ex; socket.Dispose(); }
            catch { socket.Dispose(); throw; }
        }
        throw new DestinationException(502,
            $"TCP connection failed to {context.DnsEndPoint.Host}:{context.DnsEndPoint.Port} ({lastError?.SocketErrorCode}). Checked IPs: {string.Join(", ", allowed.Select(ip => ip.ToString()))}. Check service availability, VPN, firewall and port.", lastError);
    }
    private static IResult Error(int status,string message) => Results.Json(new { error = message },statusCode:status);
    private static bool ValidHeader(string name,string value) =>
        name.Length is > 0 and <= 256 && name.All(c => char.IsAsciiLetterOrDigit(c) || "!#$%&'*+-.^_\x60|~".Contains(c)) &&
        value.Length <= 16384 && !value.Any(c => c < 32 && c != '\t' || c == 127) &&
        !ForbiddenHeaders.Contains(name) && !name.StartsWith("proxy-",StringComparison.OrdinalIgnoreCase) &&
        !name.StartsWith("sec-",StringComparison.OrdinalIgnoreCase) &&
        !name.StartsWith("x-forwarded-",StringComparison.OrdinalIgnoreCase);
    public async Task<IResult> ForwardAsync(ProxyRequest input,CancellationToken aborted)
    {
        if (!TryTarget(input.Url,out var target) || input.Method is null || !Methods.Contains(input.Method) ||
            input.Maximum < 0 || input.Maximum > ImportLimit)
            return Error(400,"Invalid target URL, HTTP method or response limit.");
        if (!TargetAllowed(target, input.Method, out _))
            return Error(403, $"Target {input.Method} {Origin(target)} is blocked by Proxy:AllowHttp/AllowHttps or AllowedOrigins.");
        if (input.BodyBase64?.Length > ((RequestLimit+2)/3)*4)
            return Error(413,"Request body exceeds 512 KiB.");
        byte[]? bytes;
        try { bytes = input.BodyBase64 is null ? null : Convert.FromBase64String(input.BodyBase64); }
        catch (FormatException) { return Error(400,"Invalid request body encoding."); }
        if (bytes?.Length > RequestLimit) return Error(413,"Request body exceeds 512 KiB.");
        if (bytes is not null && (input.Method is "GET" or "HEAD"))
            return Error(400,"GET and HEAD cannot carry a body.");
        var headers = input.Headers ?? new Dictionary<string,string>();
        if (headers.Count > 64 || headers.Any(header => header.Value is null || !ValidHeader(header.Key,header.Value)) ||
            headers.Sum(header => Encoding.UTF8.GetByteCount(header.Key)+Encoding.UTF8.GetByteCount(header.Value)) > 32768)
            return Error(400,"Invalid, restricted or oversized request headers.");
        if (!await _slots.WaitAsync(0,aborted)) return Error(429,"Proxy is busy. Start a new run manually.");
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(aborted);
            timeout.CancelAfter(TimeSpan.FromSeconds(120));
            using var request = new HttpRequestMessage(new HttpMethod(input.Method),target);
            if (bytes is not null) request.Content = new ByteArrayContent(bytes);
            foreach (var (name,value) in headers)
            {
                if (request.Headers.TryAddWithoutValidation(name,value)) continue;
                if (request.Content is null || !request.Content.Headers.TryAddWithoutValidation(name,value))
                    return Error(400,"A request header is not valid for this request.");
            }
            using var response = await _client.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,timeout.Token);
            var status = (int)response.StatusCode;
            var resultHeaders = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
            foreach (var header in response.Headers.Concat(response.Content.Headers))
            {
                if (header.Key is "__proto__" or "constructor" or "prototype") continue;
                resultHeaders[header.Key.ToLowerInvariant()] = string.Join(", ",header.Value);
            }
            await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
            using var buffer = new MemoryStream();
            var chunk = new byte[8192];
            var truncated = false;
            while (true)
            {
                var count = await stream.ReadAsync(chunk.AsMemory(),timeout.Token);
                if (count == 0) break;
                var keep = Math.Min(count,input.Maximum-(int)buffer.Length);
                if (keep > 0) buffer.Write(chunk,0,keep);
                if (keep < count) { truncated = true; break; }
            }
            // Redirects are returned as the upstream 3xx, never followed.
            return Results.Json(new { status, headers = resultHeaders, bodyBase64 = Convert.ToBase64String(buffer.ToArray()), truncated });
        }
        catch (OperationCanceledException) when (!aborted.IsCancellationRequested)
        { return Error(504,"Upstream request timed out; the server may have processed it."); }
        catch (HttpRequestException ex)
        {
            if (FindDestinationError(ex) is { } destination)
                return Error(destination.Status, destination.Message);
            var reason = ex.HttpRequestError switch
            {
                HttpRequestError.NameResolutionError => "DNS resolution failed.",
                HttpRequestError.SecureConnectionError => "TLS negotiation or certificate validation failed.",
                HttpRequestError.ConnectionError => "HTTP connection failed.",
                HttpRequestError.InvalidResponse => "The upstream returned an invalid HTTP response.",
                _ => "Upstream HTTP transport failed."
            };
            return Error(502, $"{reason} Target: {Origin(target)}. The server may have processed the request.");
        }
        catch (DestinationException ex)
        { return Error(ex.Status, ex.Message); }
        catch (IOException)
        { return Error(502,"Upstream response could not be read."); }
        finally { _slots.Release(); }
    }
    public void Dispose() { _client.Dispose(); _slots.Dispose(); }
}
