using System.Net;
#if WINDOWS
using System.ServiceProcess;
#endif
using Microsoft.AspNetCore.StaticFiles;

namespace Forma3D;

internal static class Program
{
    internal const int Port = 48321;
    internal const string Origin = "http://127.0.0.1:48321";
    internal static string Assets => Path.Combine(AppContext.BaseDirectory, "wwwroot");
    internal const string Policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
    // Emscripten's Embind generates wrappers at runtime only in this disposable worker.
    internal static string PolicyFor(string path) => path is "/convert-worker.js" or "/rhino-worker.js"
        ? "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'; worker-src 'none'"
        : Policy;

    [STAThread]
    static int Main(string[] args)
    {
#if WINDOWS
        if(args is [var path] && Path.IsPathFullyQualified(path) &&
           Environment.GetEnvironmentVariable("FORMA_TEST_SHELL_FILE")==null && QuickOpen.Forward(path)) return 0;
        if(args is ["--measure-forward",var suffix,var sample] && Guid.TryParseExact(suffix,"N",out _))
            return QuickOpen.Forward(sample,suffix)?0:3;
        return Run(args);
#else
        return CrossPlatformHost.Run(args);
#endif
    }
#if WINDOWS
    static int Run(string[] args)
    {
        if (args is ["--service"]) { ServiceBase.Run(new PreviewService()); return 0; }
        if (args is ["--serve"] or ["--test-server"]) {
            using var host = CreateServer(false,args[0]=="--test-server"?48322:Port);
            host.Run();
            return 0;
        }
        if (args is ["--test-probe"]) { Probe.Check(); return 0; }
        // Test Explorer's real shell verb with a single quoted pathname. The
        // test session explicitly names its own input and private output folder.
        if(args is [var model] && Path.IsPathFullyQualified(model) &&
           string.Equals(model,Environment.GetEnvironmentVariable("FORMA_TEST_SHELL_FILE"),StringComparison.OrdinalIgnoreCase) &&
           Environment.GetEnvironmentVariable("FORMA_TEST_SHELL_DIR") is string log && Directory.Exists(log))
            args=["--verify",Path.Combine(log,"preview.png"),model];
        ApplicationConfiguration.Initialize();
        Application.Run(new Desktop(args is ["--new-window",var input] ? [input] : args));
        return Environment.ExitCode;
    }
#endif

    internal static WebApplication CreateServer(bool service, int port=Port)
    {
        // No site configuration, discovery, hosted workers or model directory watchers.
        var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions {
            Args = [], ContentRootPath = AppContext.BaseDirectory, WebRootPath = Assets
        });
        builder.Logging.ClearProviders();
        builder.Configuration.Sources.Clear();
        builder.WebHost.ConfigureKestrel(o => {
            o.Listen(IPAddress.Loopback, port);
            o.AddServerHeader = false;
            o.Limits.MaxRequestBodySize = Probe.Limit;
            o.Limits.MaxConcurrentConnections = 64;
            o.Limits.KeepAliveTimeout = TimeSpan.FromSeconds(10);
        });
        var app = builder.Build();
        app.Use(async (context, next) => {
            var h = context.Request.Headers;
            if (!string.Equals(context.Request.Host.Value, $"127.0.0.1:{port}", StringComparison.Ordinal) ||
                h.Origin.Count > 0 && h.Origin.ToString() != $"http://127.0.0.1:{port}") {
                context.Response.StatusCode = 403;
                return;
            }
            var output = context.Response.Headers;
            output.ContentSecurityPolicy = PolicyFor(context.Request.Path.Value ?? "");
            output.XContentTypeOptions = "nosniff";
            output["Cross-Origin-Resource-Policy"] = "same-origin";
            output.CacheControl = "no-cache";
            await next();
        });
        var mime = new FileExtensionContentTypeProvider();
        mime.Mappings[".glb"] = "model/gltf-binary";
        mime.Mappings[".wasm"] = "application/wasm";
        app.UseDefaultFiles();
        app.UseStaticFiles(new StaticFileOptions { ContentTypeProvider = mime });
        app.MapGet("/api/status", () => new { name = "Forma3D", service, version = 2 });
        app.MapPost("/api/probe/{ext}", async (string ext, HttpRequest req) => {
            if (ext.Length > 12 || !ext.All(char.IsAsciiLetterOrDigit) ||
                req.ContentType != "application/octet-stream") return Results.BadRequest();
            if (req.ContentLength is null or > Probe.Limit) return Results.StatusCode(413);
            var bytes = new byte[(int)req.ContentLength.Value];
            await req.Body.ReadExactlyAsync(bytes, req.HttpContext.RequestAborted);
            return Results.Json(Probe.Inspect(ext, bytes));
        });
        return app;
    }
}

#if WINDOWS
sealed class PreviewService : ServiceBase
{
    WebApplication? server;
    public PreviewService() { ServiceName = "Forma3D"; CanShutdown = true; AutoLog = false; }
    protected override void OnStart(string[] args)
    {
        server = Program.CreateServer(true);
        server.StartAsync().GetAwaiter().GetResult();
    }
    protected override void OnStop()
    {
        server?.StopAsync(TimeSpan.FromSeconds(5)).GetAwaiter().GetResult();
        server?.DisposeAsync().AsTask().GetAwaiter().GetResult();
        server = null;
    }
    protected override void OnShutdown() => OnStop();
}
#endif
