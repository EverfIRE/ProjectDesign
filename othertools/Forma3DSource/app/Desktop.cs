using System.Net;
using System.Net.Http.Headers;
using System.ServiceProcess;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Forma3D;

internal sealed partial class Desktop : Form
{
    const string Home = "https://forma.invalid";
    static WebView2 CreateView() => new() {
        Dock = DockStyle.Fill, AllowExternalDrop=true, DefaultBackgroundColor = Color.FromArgb(22,25,29)
    };
    WebView2 web=CreateView();
    readonly System.Windows.Forms.Timer sleepTimer=new() { Interval=20000 };
    JsonElement? saved;
    bool released;
    int visibilityVersion;
    readonly FileExtensionContentTypeProvider mimes = new();
    readonly Lazy<HttpClient> client = new(()=>new HttpClient(new HttpClientHandler { UseProxy=false, AllowAutoRedirect=false }) {
        BaseAddress = new Uri(Program.Origin), Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = 4096
    });
    readonly string? first, verify;
    readonly StartupTrace? trace;
    readonly string? repeat;
    readonly string testChannel=Guid.NewGuid().ToString("N");
    bool measuringSecond;
    int openId;
    QuickOpen? listener;
    string? queued;
    readonly bool powerTest;
    readonly bool toolsTest;
    readonly string[]? dropTest;
    ModelFiles? files, staged;
    CancellationTokenSource? opening;
    bool active, initialized, closing, minimized;
    TaskCompletionSource? starting;
    Label? splash;
    readonly HashSet<Task> jobs = [];
    public Desktop(string[] args)
    {
        if (args.Length >= 2 && args[0] is "--verify" or "--verify-tools" or "--verify-idle" or "--verify-drop" or "--measure") {
            toolsTest=args[0]=="--verify-tools";
            powerTest=args[0]=="--verify-idle";
            verify = Path.GetFullPath(args[1]);
            if(args[0]=="--measure") {
                trace=new StartupTrace(verify);
                repeat=args.ElementAtOrDefault(3);
            }
            if(args[0]=="--verify-drop") dropTest=args[2..];
            else first = args.ElementAtOrDefault(2);
            ShowInTaskbar = false;
            Opacity = 0;
        } else first = args.FirstOrDefault();
        Text = "Forma 3D  ·  形览";
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1360, 880);
        MinimumSize = new Size(860, 620);
        BackColor = web.DefaultBackgroundColor;
        Controls.Add(web);
        if (!string.IsNullOrWhiteSpace(first)) {
            Text=Path.GetFileName(first)+"   ·   Forma 3D";
            splash=new Label {
                Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,
                Text="正在打开  "+Path.GetFileName(first),UseMnemonic=false,
                ForeColor=Color.FromArgb(190,208,214),BackColor=BackColor
            };
            Controls.Add(splash);
            splash.BringToFront();
        }
        sleepTimer.Tick += (_,_) => {
            sleepTimer.Stop();
            if(!minimized || closing || jobs.Count>0 || saved is null || web.IsDisposed) return;
            if(!saved.Value.GetProperty("demo").GetBoolean() && files?.CanReopen()!=true) return;
            initialized=false;
            released=true;
            Controls.Remove(web);
            web.Dispose();
        };
        Shown += async (_,_) => {
            trace?.Mark("shown");
            try { await Init(); }
            catch(Exception ex) { Fail(ex.Message); }
        };
        Activated += (_,_) => { active=true; NotifyActivity(); };
        Deactivate += (_,_) => { active=false; NotifyActivity(); };
        Resize += (_,_) => { UpdateVisibility(); SendCaption(); };
        FormClosing += async (_,args) => {
            closing=true;
            listener?.Dispose();
            listener=null;
            if(trace==null) opening?.Cancel();
            var release=MayaSession.Release();
            if (jobs.Count==0 && release.IsCompleted) return;
            args.Cancel=true;
            Hide();
            await Task.WhenAll(jobs.ToArray());
            await release;
            if (!IsDisposed) BeginInvoke(Close);
        };
        FormClosed += (_,_) => {
            sleepTimer.Dispose(); web.Dispose(); staged?.Dispose(); files?.Dispose();
            if(client.IsValueCreated) client.Value.Dispose();
        };
    }
    bool AcceptFile(string path)
    {
        if(closing || IsDisposed || !Enabled) return false;
        if(!initialized || released) queued=path;
        if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
        if(verify==null) { Activate(); web.Focus(); }
        if(queued==null) OpenReceived(path);
        return true;
    }
    void OpenReceived(string path)
    {
        Send(new {kind="preparing",name=Path.GetFileName(path),openId=openId+1});
        BeginOpen(path);
    }
    void NotifyActivity()
    {
        if (!initialized || closing) return;
        var core = web.CoreWebView2;
        bool running = !minimized && (active || (verify != null && !powerTest));
        core.MemoryUsageTargetLevel = running ? CoreWebView2MemoryUsageTargetLevel.Normal :
            CoreWebView2MemoryUsageTargetLevel.Low;
        Send(new {kind="activity", active=running});
    }
    async void UpdateVisibility()
    {
        if (closing || (WindowState==FormWindowState.Minimized)==minimized) return;
        if (released && WindowState!=FormWindowState.Minimized) {
            released=minimized=false;
            web=CreateView();
            Controls.Add(web);
            try { await Init(restoring:true); }
            catch (Exception ex) { if(!closing) Fail(ex.Message); }
            return;
        }
        if(!initialized) return;
        sleepTimer.Stop();
        var transition=++visibilityVersion;
        minimized = WindowState==FormWindowState.Minimized;
        var core = web.CoreWebView2;
        try {
            if (minimized) {
                _=MayaSession.Release();
                NotifyActivity();
                // Freeze JS first. Save only camera, clip and UI values, never mesh data.
                var json=await core.ExecuteScriptAsync("window.formaSleepState?.() ?? null");
                if(closing || transition!=visibilityVersion) return;
                var state=JsonSerializer.Deserialize<JsonElement?>(json);
                if(state.HasValue && (state.Value.GetProperty("demo").GetBoolean() ||
                    (files!=null && state.Value.TryGetProperty("url",out var url)
                     && url.GetString()=="/model/"+files.Key+"/"))) {
                    saved=state;
                    sleepTimer.Start();
                }
                web.Visible=false;
                await core.TrySuspendAsync();
                if (!closing && !minimized && core.IsSuspended) core.Resume();
            } else {
                saved=null;
                core.Resume();
                web.Visible=true;
                NotifyActivity();
            }
        } catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException) {
            if (!closing && !minimized) { web.Visible=true; NotifyActivity(); }
        }
    }
    void Fail(string error)
    {
        opening?.Cancel();
        starting?.TrySetCanceled();
        Environment.ExitCode = 1;
        if (verify != null) File.WriteAllText(verify+".error", error);
        else MessageBox.Show(this, error, "Forma 3D", MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }
    async Task Init(bool restoring=false)
    {
        var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Forma3D",verify!=null?"WebView-Test":"WebView");
        TaskCompletionSource<CoreWebView2Environment>? environmentReady=null;
        if(!restoring && !string.IsNullOrEmpty(first)) {
            // Native adapters can start before WebView has an environment or a renderer.
            environmentReady=new(TaskCreationOptions.RunContinuationsAsynchronously);
            starting=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            BeginOpen(first,environment:environmentReady.Task,
                refresh:trace!=null && Environment.GetEnvironmentVariable("FORMA_MEASURE_FRESH")=="1");
        }
        CoreWebView2Environment env;
        try { env=await CoreWebView2Environment.CreateAsync(null,data); }
        catch { environmentReady?.TrySetCanceled(); throw; }
        environmentReady?.TrySetResult(env);
        trace?.Mark("environment");
        if(closing) return;
        var init=web.EnsureCoreWebView2Async(env);
        if(!restoring && (verify==null || trace!=null)) listener=QuickOpen.Start(AcceptFile,verify==null?"":testChannel);
        await init;
        trace?.Mark("webview");
        if(closing) return;
        var core = web.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsSwipeNavigationEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        try { core.Settings.IsNonClientRegionSupportEnabled = true; nativeDrag = true; }
        catch (NotImplementedException) { nativeDrag = false; }
        core.NewWindowRequested += (_,e) => e.Handled = true;
        core.NavigationStarting += (_,e) => e.Cancel = e.Uri != Home + "/index.html";
        core.PermissionRequested += (_,e) => e.State = CoreWebView2PermissionState.Deny;
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += Resource;
        core.WebMessageReceived += Message;
        if(powerTest) await WatchFrames(core);
        if(trace!=null) await core.AddScriptToExecuteOnDocumentCreatedAsync(StartupTrace.Script);
        core.Navigate(Home + "/index.html");
        // Native adapters can use up to four minutes for a fresh export.
        var testTimeout=first!=null && ModelFiles.RequiresConversion(first) ? 330000 : 90000;
        if(trace!=null) {
            await Task.Delay(testTimeout);
            if(!IsDisposed && !closing) Fail("Timed out before the first model frame.");
            return;
        }
        if (verify != null && !restoring) {
            for (var i=0;i<testTimeout/200 && !IsDisposed;i++) {
                await Task.Delay(200);
                if (IsDisposed) return;
                var state = await core.ExecuteScriptAsync("document.body?.dataset.state");
                if (state != "\"loaded\"" && state != "\"error\"") continue;
                if(files?.Completion is Task completed) await completed;
                await Task.Delay(700);
                if(dropTest!=null) {
                    await VerifyDrops(core,verify,dropTest);
                    Close();
                    return;
                }
                if(powerTest) {
                    await VerifyIdle(core,verify);
                    Close();
                    return;
                }
                if(toolsTest && state=="\"loaded\"") {
                    await VerifyTools(core,verify);
                    Close();
                    return;
                }
                var info = await core.ExecuteScriptAsync("document.body.innerText");
                File.WriteAllText(verify+".txt", JsonSerializer.Deserialize<string>(info), Encoding.UTF8);
                using (var stream = File.Create(verify)) await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                if (state=="\"loaded\"" && await core.ExecuteScriptAsync("!document.getElementById('rig-controls').hidden")=="true") {
                    await core.ExecuteScriptAsync("""
                        document.getElementById('rig').click()
                        if (!document.getElementById('animation').hidden) {
                            const slider=document.getElementById('time')
                            slider.value=Number(slider.max)*0.47
                            slider.dispatchEvent(new Event('input'))
                        }
                        """);
                    await Task.Delay(350);
                    using var stream=File.Create(Path.ChangeExtension(verify,"pose.png"));
                    await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
                }
                if (state == "\"error\"") Environment.ExitCode = 2;
                Close();
                return;
            }
            if (!IsDisposed) Fail("WebView timeout");
        }
    }

    // Retain the displayed model until its replacement is known to be usable.
    async void Resource(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var req = e.Request;
        if (req.Uri.StartsWith("blob:") || req.Uri.StartsWith("data:")) return;
        var def = e.GetDeferral();
        try {
            var uri = new Uri(req.Uri);
            if (uri.GetLeftPart(UriPartial.Authority) != Home) throw new IOException();
            string path = uri.AbsolutePath;
            Stream body;
            string mime;
            if (path.StartsWith("/api/")) {
                body = new MemoryStream(await Api(path, req));
                mime = "application/json";
            } else {
                string full;
                if (staged != null && path.StartsWith("/model/" + staged.Key + "/", StringComparison.Ordinal))
                    full = await staged.ResolveAsync(path[40..]);
                else if (files != null && path.StartsWith("/model/" + files.Key + "/", StringComparison.Ordinal))
                    full = await files.ResolveAsync(path[40..]);
                else {
                    var rel = Uri.UnescapeDataString(path[1..]).Replace('/',Path.DirectorySeparatorChar);
                    if (rel.Contains(':') || Path.IsPathRooted(rel)) throw new IOException();
                    full = Path.GetFullPath(rel,Program.Assets);
                    if (!full.StartsWith(Program.Assets + Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) throw new IOException();
                }
                mime = mimes.TryGetContentType(full,out var type) ? type : "application/octet-stream";
                if (full.EndsWith(".wasm")) mime = "application/wasm";
                body = new FileStream(full,FileMode.Open,FileAccess.Read,FileShare.ReadWrite | FileShare.Delete);
            }
            e.Response = web.CoreWebView2.Environment.CreateWebResourceResponse(body,200,"OK",
                $"Content-Type: {mime}\r\nContent-Length: {body.Length}\r\nCache-Control: no-store\r\nContent-Security-Policy: {Program.PolicyFor(path)}\r\nX-Content-Type-Options: nosniff");
        } catch {
            if (!IsDisposed) e.Response = web.CoreWebView2.Environment.CreateWebResourceResponse(null,404,"Not Found","");
        } finally { def.Complete(); }
    }

    static bool Running()
    {
        try {
            using var sc = new ServiceController("Forma3D");
            return sc.Status == ServiceControllerStatus.Running;
        } catch (InvalidOperationException) { return false; }
    }
    async Task<byte[]> Api(string path, CoreWebView2WebResourceRequest request)
    {
        var options = JsonSerializerOptions.Web;
        bool running = Running();
        if (path == "/api/status") {
            if (running) {
                try { return await client.Value.GetByteArrayAsync(path); } catch (Exception) { }
            }
            return JsonSerializer.SerializeToUtf8Bytes(new { name="Forma3D", service=false },options);
        }
        if (!path.StartsWith("/api/probe/") || path.Length > 23 || !path[11..].All(char.IsAsciiLetterOrDigit)) throw new IOException();
        var buffer = new byte[Probe.Limit];
        var count = request.Content?.ReadAtLeast(buffer, buffer.Length, false) ?? 0;
        var head = buffer[..count];
        if (running) {
            try {
                using var content = new ByteArrayContent(head);
                content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
                using var result = await client.Value.PostAsync(path, content);
                if (result.StatusCode == HttpStatusCode.OK) return await result.Content.ReadAsByteArrayAsync();
            } catch (Exception) { }
        }
        return JsonSerializer.SerializeToUtf8Bytes(Probe.Inspect(path[11..],head),options);
    }
    void Send(object payload)
    {
        if (!closing && initialized && !web.IsDisposed) web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(payload));
    }
    void Message(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (e.Source != Home+"/index.html") return;
        var message = e.TryGetWebMessageAsString();
        if(message.StartsWith("window-",StringComparison.Ordinal)) { WindowCommand(message); return; }
        if(trace!=null && message.StartsWith("measured:",StringComparison.Ordinal)) {
            trace.Finish(message[9..],measuringSecond);
            if(repeat!=null && !measuringSecond) {
                measuringSecond=true;
                _=MeasureForward();
                return;
            }
            BeginInvoke(Close);
            return;
        }
        if (message == "ready") {
            trace?.Mark("ready");
            splash?.Dispose();
            splash=null;
            initialized=true;
            SendCaption(true);
            NotifyActivity();
            UpdateVisibility();
            if(queued is string next) {
                queued=null;
                saved=null;
                CancelPending();
                starting?.TrySetResult();
                starting=null;
                OpenReceived(next);
            }
            else if (starting!=null) {
                Send(new {kind="preparing",name=Path.GetFileName(first),openId});
                starting.SetResult();
                starting=null;
            }
            else if (saved.HasValue) {
                var state=saved.Value;
                saved=null;
                Send(new {kind="resume",saved=state,model=state.GetProperty("demo").GetBoolean()?null:files?.Describe()});
            }
            else if (files != null) Send(files.Describe());
            else Send(new {kind="demo"});
        }
        if (message=="associations") ShowAssociationStatus();
        if (message=="refresh" && files?.Converter!=null) BeginOpen(files.Source,refresh:true);
        if (message=="trim-cache") TrimPreviews();
        if (message=="default-apps") {
            try {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(
                    "ms-settings:defaultapps?registeredAppUser=Forma%203D") { UseShellExecute=true })?.Dispose();
            } catch(System.ComponentModel.Win32Exception) {
                Send(new {kind="notice",text="请在 Windows 设置中打开「应用 → 默认应用 → Forma 3D」。"});
            }
        }
        if (message == "open") BeginInvoke(() => {
            using var dialog = new OpenFileDialog {
                Title = "打开三维模型",
                Filter = "三维模型|" + File.ReadAllText(Path.Combine(Program.Assets,"formats.txt")).Trim() + "|所有文件|*.*"
            };
            if (dialog.ShowDialog(this) == DialogResult.OK) BeginOpen(dialog.FileName);
        });
        if (message == "activate-drop" && verify==null && !minimized) {
            Activate();
            web.Focus();
        }
        if (message.StartsWith("drop:",StringComparison.Ordinal) && int.TryParse(message.AsSpan(5),out var request)) {
            // Only accept native File objects provided by WebView2, never a JS path.
            var file=e.AdditionalObjects?.OfType<CoreWebView2File>().FirstOrDefault();
            if (file!=null && !string.IsNullOrEmpty(file.Path)) BeginOpen(file.Path,request);
            else Send(new {kind="drop-fallback",request});
        }
        if (message == "cancel") CancelPending();
        if (staged!=null && message=="loaded:/model/"+staged.Key+"/") {
            trace?.Mark("loaded");
            files?.Dispose();
            files=staged;
            staged=null;
            Text=Path.GetFileName(files.Source)+"   ·   Forma 3D";
        }
        if (message.StartsWith("local:",StringComparison.Ordinal)) {
            files?.Dispose();
            files=null;
            var title=message[6..].Replace("\r","").Replace("\n","");
            Text=title.Length is >0 and <=255 ? title+"   ·   Forma 3D" : "Forma 3D  ·  形览";
        }
    }

    async Task MeasureForward()
    {
        await Task.Delay(350);
        if(closing) return;
        var start=new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath!) {
            UseShellExecute=false, CreateNoWindow=true, ArgumentList={"--measure-forward",testChannel,repeat!}
        };
        trace!.Restart();
        using var proc=System.Diagnostics.Process.Start(start)!;
        await proc.WaitForExitAsync();
        if(!closing && proc.ExitCode!=0) Fail("Double-click forwarding failed");
    }
    void CancelPending()
    {
        opening?.Cancel();
        staged?.Dispose();
        staged=null;
    }
    async void TrimPreviews()
    {
        var removed=await Task.Run(()=>PreviewCache.Trim(true));
        Send(new {kind="cache-cleared",removed});
    }
    async void BeginOpen(string path,int request=0,Task<CoreWebView2Environment>? environment=null,bool refresh=false)
    {
        if (closing) return;
        var job=OpenFile(path,request,environment??Task.FromResult(web.CoreWebView2.Environment),refresh);
        jobs.Add(job);
        try { await job; } finally { jobs.Remove(job); }
    }
    async Task OpenFile(string path,int request,Task<CoreWebView2Environment> environment,bool refresh)
    {
        CancelPending();
        int id=++openId;
        using var token = opening = new CancellationTokenSource();
        ModelFiles? pending = null;
        var gate=starting?.Task ?? Task.CompletedTask;
        try {
            pending = new ModelFiles(path);
            if (pending.Converter is string converter) {
                var model=pending;
                var conversion=Task.Run(()=>model.ConvertAsync(token.Token,refresh),token.Token);
                await Task.WhenAny(gate.IsCompleted?Task.Delay(110,token.Token):gate,conversion);
                if(!conversion.IsCompleted && !token.IsCancellationRequested) {
                    Send(new {kind="converting", name=Path.GetFileName(path), converter, request,openId=id});
                    if(model.OriginalExt=="uasset") {
                        var thumb=await Task.Run(()=>ModelFiles.Thumbnail(path));
                        if(thumb!=null && !token.IsCancellationRequested && !conversion.IsCompleted)
                            Send(new {kind="thumbnail",thumb,request,openId=id});
                    }
                }
                await conversion;
                trace?.Mark("converted");
            }
            await pending.Prepare(await environment.WaitAsync(token.Token),token.Token);
            trace?.Mark("prepared");
            await gate.WaitAsync(token.Token);
            token.Token.ThrowIfCancellationRequested();
            staged=pending;
            pending=null;
            var finish=staged.Completion;
            if(!staged.TrySend(web.CoreWebView2,request,id)) Send(staged.Describe(request,id));
            try { await finish; }
            catch (Exception) when(!token.IsCancellationRequested) {
                Send(new {kind="notice",text="模型已打开，部分依赖未完成转换，未保存缓存。"});
            }
        } catch (OperationCanceledException) { }
        catch (Exception ex) {
            try { await gate.WaitAsync(token.Token); } catch(OperationCanceledException) { return; }
            if(!token.IsCancellationRequested) Send(new {kind="error", text=ex.Message, request,openId=id});
        }
        finally {
            pending?.Dispose();
            if (opening==token) opening=null;
        }
    }
}
