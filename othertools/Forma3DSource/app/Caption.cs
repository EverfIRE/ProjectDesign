using System.Runtime.InteropServices;

namespace Forma3D;

internal sealed partial class Desktop
{
    bool nativeDrag;
    bool? sentMaximized;
    const int NcCalcSize=0x0083, NcLeftDown=0x00A1, CaptionHit=2;

    // Keep Windows' native sizing frame, work-area sizing, snap and system
    // menu. Replace only the caption with the WebView's draggable toolbar.
    protected override void WndProc(ref Message message)
    {
        if (message.Msg==NcCalcSize && message.WParam!=0 && message.LParam!=0) {
            var rect=message.LParam;
            int left=Marshal.ReadInt32(rect), top=Marshal.ReadInt32(rect,4);
            base.WndProc(ref message);
            int border=Marshal.ReadInt32(rect)-left;
            Marshal.WriteInt32(rect,4,top+Math.Max(0,border));
            message.Result=IntPtr.Zero;
            return;
        }
        base.WndProc(ref message);
    }

    void SendCaption(bool force=false)
    {
        if (!initialized || closing || released || WindowState==FormWindowState.Minimized) return;
        bool maximized=WindowState==FormWindowState.Maximized;
        if (!force && maximized==sentMaximized) return;
        sentMaximized=maximized;
        Send(new {kind="caption", maximized, nativeDrag});
    }

    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll",EntryPoint="SendMessageW")]
    static extern nint SendWindowMessage(nint hwnd,int msg,nint wParam,nint lParam);

    void WindowCommand(string command)
    {
        if (closing || !initialized) return;
        switch(command) {
            case "window-minimize": WindowState=FormWindowState.Minimized; break;
            case "window-maximize":
                WindowState=WindowState==FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                break;
            case "window-close": BeginInvoke(Close); break;
            case "window-drag" when !nativeDrag:
                ReleaseCapture();
                var cursor=Cursor.Position;
                SendWindowMessage(Handle,NcLeftDown,CaptionHit,(cursor.Y<<16)|(cursor.X&0xffff));
                break;
        }
    }
}
