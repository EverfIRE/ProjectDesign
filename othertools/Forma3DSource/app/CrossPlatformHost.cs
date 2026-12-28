using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Microsoft.AspNetCore.StaticFiles;

namespace Forma3D;

// One immutable selection per process. Only a local launch can select a file
// or start a converter. The web client can observe or cancel its own session.
internal static class CrossPlatformHost
{
    static readonly FileExtensionContentTypeProvider Mimes = new();

    public static int Run(string[] args)
    {
        if (args is ["--help"] or ["-h"])
        {
            Console.WriteLine("Forma 3D cross-platform preview");
            Console.WriteLine("Usage: Forma3D [model-file]");
            Console.WriteLine("The preview opens in the default browser. Press Ctrl+C to stop the local server.");
            return 0;
        }

        bool native = Environment.GetEnvironmentVariable("FORMA_NATIVE_HOST") == "1";
        string? path = args.FirstOrDefault(a => !a.StartsWith("-", StringComparison.Ordinal));
        ModelFiles? selected = null;
        try
        {
            if (path != null)
            {
                selected = new ModelFiles(path);
                if (selected.Converter != null && !(OperatingSystem.IsMacOS() && selected.OriginalExt == "uasset"))
                    throw new IOException($"{selected.OriginalExt.ToUpperInvariant()} 需要本机转换器。请先导出为 GLB、FBX 或 OBJ。");
            }
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException)
        {
            selected?.Dispose();
            if (native) Console.WriteLine("FORMA_ERROR=" + ex.Message);
            else Console.Error.WriteLine($"Forma 3D: {ex.Message}");
            return 2;
        }

        using var model = selected;
        var port = FindPort();
        using var host = Program.CreateServer(false, port);
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(host.Lifetime.ApplicationStopping);
        var ready = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (model != null) AttachRoutes(host, model, ready.Task, cancel);
        host.Start();

        var url = $"http://127.0.0.1:{port}/index.html" +
            (model == null ? "" : $"?session={model.Key}");
        if (native)
        {
            Console.WriteLine($"FORMA_URL={url}");
        }
        else
        {
            if (!OpenBrowser(url))
                Console.WriteLine($"Open this URL in a browser: {url}");
            else
                Console.WriteLine($"Forma 3D is running at {url}");
            Console.WriteLine("Press Ctrl+C to stop the local preview server.");
        }

        var preparation = PrepareAsync(model, ready, cancel.Token);
        try { host.WaitForShutdown(); }
        finally
        {
            cancel.Cancel();
            preparation.GetAwaiter().GetResult();
        }
        return 0;
    }

    static async Task PrepareAsync(ModelFiles? model, TaskCompletionSource<string?> ready, CancellationToken token)
    {
        try
        {
            if (model?.Converter != null)
                await model.ConvertAsync(token, refresh: Environment.GetEnvironmentVariable("FORMA_REFRESH") == "1");
            ready.SetResult(null);
        }
        catch (OperationCanceledException) { ready.SetResult("已取消预览。"); }
        catch (Exception ex) { ready.SetResult(ex.Message); }
    }

    static void AttachRoutes(WebApplication app, ModelFiles model, Task<string?> ready, CancellationTokenSource cancel)
    {
        app.MapGet("/api/session/{id}", (string id) =>
        {
            if (id != model.Key) return Results.NotFound();
            var name = Path.GetFileName(model.Source);
            if (!ready.IsCompleted)
                return Results.Json(new { kind = "converting", name, converter = model.Converter }, statusCode: 202);
            if (ready.Result is string error) return Results.Json(new { kind = "error", name, text = error });
            return Results.Json(model.Describe());
        });
        app.MapPost("/api/session/{id}/cancel", (string id) =>
        {
            if (id != model.Key) return Results.NotFound();
            cancel.Cancel();
            return Results.NoContent();
        });
        app.MapGet("/model/{id}/{**resource}", async (string id, string? resource, HttpContext context) =>
        {
            if (id != model.Key || !ready.IsCompletedSuccessfully || ready.Result != null) return Results.NotFound();
            string file;
            try { file = await model.ResolveAsync(resource ?? "main"); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or UriFormatException)
            {
                return Results.NotFound();
            }
            if (!File.Exists(file)) return Results.NotFound();
            var type = Mimes.TryGetContentType(file, out var mime) ? mime : "application/octet-stream";
            context.Response.Headers.CacheControl = "no-store";
            return Results.File(file, type, enableRangeProcessing: true);
        });
    }

    static int FindPort()
    {
        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        catch (SocketException) { return Program.Port; }
    }

    static bool OpenBrowser(string url)
    {
        try
        {
            if (OperatingSystem.IsMacOS())
            {
                Process.Start(new ProcessStartInfo("open") { UseShellExecute = false, ArgumentList = { url } });
                return true;
            }
            if (OperatingSystem.IsLinux())
            {
                Process.Start(new ProcessStartInfo("xdg-open") { UseShellExecute = false, ArgumentList = { url } });
                return true;
            }
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
        {
            return false;
        }
    }
}
