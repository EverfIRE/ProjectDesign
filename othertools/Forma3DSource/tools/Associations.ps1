# Per-user Explorer handlers. Never edit Explorer's protected UserChoice data.
function Update-FormaAssociations {
    param([string]$Exe,[string[]]$Formats,[switch]$SetDefaults,[switch]$Unregister)
    $hive=[Microsoft.Win32.Registry]::CurrentUser
    $classes='Software\Classes'
    $config='Software\Forma3D'
    $caps="$config\Capabilities"
    $apps='Software\RegisteredApplications'
    $previous="$config\PreviousTypes"
    $keepDefaults=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'PreserveDefaults.txt') -Encoding UTF8
    $eligible=@($Formats | Where-Object {$_ -match '^\.[a-z0-9]+$' -and $_ -notin $keepDefaults} | Sort-Object -Unique)
    $oldCaps=[Microsoft.Win32.Registry]::GetValue("HKEY_CURRENT_USER\$apps",'Forma 3D','')
    if($oldCaps -and $oldCaps -ne $caps){throw 'Another application already uses this registration name.'}
    $registered=$hive.OpenSubKey("$caps\FileAssociations")
    if($registered){
        foreach($ext in $registered.GetValueNames()) {
            # Retire only our own previous registrations, including formats newly excluded on upgrade.
            if($ext -notmatch '^\.[a-z0-9]+$' -or (!$Unregister -and $ext -in $eligible)){continue}
            $id="Forma3D.Model$ext"
            if ($registered.GetValue($ext) -ne $id){continue}
            $key=$hive.OpenSubKey("$classes\$ext",$true)
            $history=$hive.OpenSubKey($previous,$true)
            if($key){
                # Restore only the fallback still owned by this program.
                if($key.GetValue('') -eq $id) {
                    $old=$null
                    if($history){$old=$history.GetValue($ext)}
                    if($old){$key.SetValue('',$old)}else{$key.DeleteValue('',$false)}
                }
                $open=$key.OpenSubKey('OpenWithProgids',$true)
                if($open){$open.DeleteValue($id,$false);$open.Close()}
                $key.Close()
            }
            if($history){$history.DeleteValue($ext,$false);$history.Close()}
            $hive.DeleteSubKeyTree("$classes\$id",$false)
        }
        $registered.Close()
    }
    if($Unregister) {
        if($oldCaps -eq $caps){
            $a=$hive.OpenSubKey($apps,$true)
            $a.DeleteValue('Forma 3D',$false)
            $a.Close()
            $hive.DeleteSubKeyTree($caps,$false)
            $hive.DeleteSubKeyTree($previous,$false)
        }
    } else {
        if(!$eligible.Count -or !(Test-Path -LiteralPath $Exe -PathType Leaf)) {throw 'No supported model types or missing executable.'}
        $icon='"'+$Exe+'",0'
        $command='"'+$Exe+'" "%1"'
        $cap=$hive.CreateSubKey($caps)
        $cap.SetValue('ApplicationName','Forma 3D')
        $cap.SetValue('ApplicationDescription','Preview 3D models, materials and skeletal animation')
        $cap.SetValue('ApplicationIcon',$icon)
        $map=$cap.CreateSubKey('FileAssociations')
        foreach($name in $map.GetValueNames()) {if($name -notin $eligible){$map.DeleteValue($name)}}
        $history=$hive.CreateSubKey($previous)
        foreach($ext in $eligible) {
            $id="Forma3D.Model$ext"
            $prog=$hive.CreateSubKey("$classes\$id")
            $prog.SetValue('',('Forma 3D - '+$ext.Substring(1).ToUpperInvariant()+' Model'))
            $prog.SetValue('FriendlyTypeName',($ext.Substring(1).ToUpperInvariant()+' Model'))
            $app=$prog.CreateSubKey('Application')
            $app.SetValue('ApplicationName','Forma 3D')
            $app.SetValue('ApplicationIcon',$icon)
            $app.Close()
            $defaultIcon=$prog.CreateSubKey('DefaultIcon')
            $defaultIcon.SetValue('',$icon)
            $defaultIcon.Close()
            $action=$prog.CreateSubKey('shell\open\command')
            $action.SetValue('',$command)
            $action.Close()
            $prog.Close()
            $map.SetValue($ext,$id)
            $key=$hive.CreateSubKey("$classes\$ext")
            $open=$key.CreateSubKey('OpenWithProgids')
            $open.SetValue($id,[byte[]]@(),[Microsoft.Win32.RegistryValueKind]::None)
            $open.Close()
            if($SetDefaults -and $key.GetValue('') -ne $id) {
                $history.SetValue($ext,[string]$key.GetValue('',''))
                $key.SetValue('',$id)
            }
            $key.Close()
        }
        $history.Close()
        $map.Close()
        $cap.Close()
        $a=$hive.CreateSubKey($apps)
        $a.SetValue('Forma 3D',$caps)
        $a.Close()
    }
    if(!('FormaAssociations' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FormaAssociations {
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(uint eventId, uint flags, IntPtr item1, IntPtr item2);
}
'@
    }
    [FormaAssociations]::SHChangeNotify(0x08000000,0,[IntPtr]::Zero,[IntPtr]::Zero)
}
