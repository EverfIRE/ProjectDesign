using System.Runtime.InteropServices;
using System.Text;

namespace Forma3D;

internal sealed partial class Desktop
{
    [DllImport("shlwapi.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int AssocQueryStringW(uint flags,uint kind,string extension,string? verb,StringBuilder output,ref uint length);

    static object AssociationStatus() {
        const uint Executable=2;
        var preserved=File.ReadAllLines(Path.Combine(AppContext.BaseDirectory,"PreserveDefaults.txt"));
        var extensions=File.ReadAllText(Path.Combine(Program.Assets,"formats.txt")).Trim().Split(';')
            .Select(s=>s.TrimStart('*')).Except(preserved,StringComparer.OrdinalIgnoreCase).Order().ToArray();
        var pending=new List<string>();
        var path=new StringBuilder(32768);
        foreach(string ext in extensions) {
            path.Clear();
            uint length=(uint)path.Capacity;
            if(AssocQueryStringW(0,Executable,ext,null,path,ref length)!=0 ||
               !string.Equals(path.ToString(),Environment.ProcessPath,StringComparison.OrdinalIgnoreCase))
                pending.Add(ext);
        }
        return new {kind="associations",total=extensions.Length,pending,preserved};
    }

    // Query only when Help opens or the user returns from Windows Settings.
    async void ShowAssociationStatus() {
        try { Send(await Task.Run(AssociationStatus)); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) {
            Send(new {kind="associations",total=0,pending=Array.Empty<string>()});
        }
    }
}
