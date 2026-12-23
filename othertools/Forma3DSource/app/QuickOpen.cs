using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace Forma3D;

// Forward Explorer launches only to a live window of this installation in
// this user's session. No service changes, persistent helper or idle polling.
internal sealed class QuickOpen : IDisposable
{
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint pid);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint pid);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint id);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    static string Name(string suffix)=>"Forma3D.Open."+Process.GetCurrentProcess().SessionId+"."+typeof(QuickOpen).Module.ModuleVersionId+suffix;

    static bool SameApp(uint pid) {
        using var other=Process.GetProcessById((int)pid);
        return string.Equals(other.MainModule?.FileName,Environment.ProcessPath,StringComparison.OrdinalIgnoreCase);
    }

    internal static bool Forward(string path,string suffix="") {
        if(!Path.IsPathFullyQualified(path) || path.Length>32767 || (suffix=="" && GetAsyncKeyState(0x10)<0)) return false;
        try {
            using var pipe=new NamedPipeClientStream(".",Name(suffix),PipeDirection.InOut,
                PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly,TokenImpersonationLevel.Identification);
            pipe.Connect(0);
            if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out var pid) || !SameApp(pid)) return false;
            if(suffix=="") AllowSetForegroundWindow(pid);
            using var timeout=new CancellationTokenSource(800);
            var bytes=Encoding.UTF8.GetBytes(path);
            pipe.Write(BitConverter.GetBytes(bytes.Length));
            pipe.Write(bytes);
            byte[] ack=new byte[1];
            pipe.ReadExactlyAsync(ack,timeout.Token).AsTask().GetAwaiter().GetResult();
            pipe.WriteByte(1);
            return ack[0]==1;
        } catch(Exception) { return false; } // Start independently if no responsive peer.
    }

    readonly CancellationTokenSource stop=new();
    readonly NamedPipeServerStream server;
    QuickOpen(string suffix) {
        server=new NamedPipeServerStream(Name(suffix),PipeDirection.InOut,1,PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly,131072,4096);
    }
    internal static QuickOpen? Start(Func<string,bool> accept,string suffix="") {
        try {
            var listener=new QuickOpen(suffix);
            _=listener.Listen(accept,listener.stop.Token);
            return listener;
        } catch(Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }
    async Task Listen(Func<string,bool> accept,CancellationToken token) {
        // The Windows Forms synchronization context dispatches accept on the UI thread.
        while(!token.IsCancellationRequested) {
            try {
                await server.WaitForConnectionAsync(token);
                if(!GetNamedPipeClientProcessId(server.SafePipeHandle,out var id) || !SameApp(id)) continue;
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
                timeout.CancelAfter(1500);
                var header=new byte[4];
                await server.ReadExactlyAsync(header,timeout.Token);
                int size=BitConverter.ToInt32(header);
                if(size<=0 || size>131068) continue;
                var bytes=new byte[size];
                await server.ReadExactlyAsync(bytes,timeout.Token);
                var path=Encoding.UTF8.GetString(bytes);
                if(!Path.IsPathFullyQualified(path) || token.IsCancellationRequested || !accept(path)) continue;
                server.WriteByte(1);
                // Disconnect only after the client has consumed the acknowledgement.
                await server.ReadExactlyAsync(header.AsMemory(0,1),timeout.Token);
            } catch(Exception e) when (e is IOException or OperationCanceledException or InvalidOperationException
                or ArgumentException or System.ComponentModel.Win32Exception) { }
            finally {
                if(!token.IsCancellationRequested && server.IsConnected) server.Disconnect();
            }
        }
    }
    public void Dispose() {
        stop.Cancel();
        server.Dispose();
        stop.Dispose();
    }
}
