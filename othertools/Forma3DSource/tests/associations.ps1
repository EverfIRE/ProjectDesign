[CmdletBinding()]
param([string]$Report, [string]$Before, [string]$ExpectedExe)
$ErrorActionPreference='Stop'
if (!('FormaShellQuery' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FormaShellQuery {
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, ExactSpelling=true)]
    static extern int AssocQueryStringW(uint flags,uint kind,string assoc,string extra,StringBuilder text, ref uint length);
    public static string Get(string ext,uint kind) {
        uint len=32768;
        var text=new StringBuilder((int)len);
        return AssocQueryStringW(0,kind,ext,null,text,ref len)==0?text.ToString():null;
    }
}
'@
}
$list=Join-Path $PSScriptRoot '..\app\wwwroot\formats.txt'
$types=[IO.File]::ReadAllText($list).Trim().Replace('*','').Split(';')
$records=foreach($ext in $types){
    $key="HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$ext"
    [pscustomobject]@{
        extension=$ext
        excluded=$ext -in @('.max','.mb','.blend','.ase','.mdc','.pcd')
        progId=[FormaShellQuery]::Get($ext,20)
        executable=[FormaShellQuery]::Get($ext,2)
        command=[FormaShellQuery]::Get($ext,1)
        choice=[Microsoft.Win32.Registry]::GetValue("$key\UserChoice",'ProgId',$null)
        choiceLatest=[Microsoft.Win32.Registry]::GetValue("$key\UserChoiceLatest\ProgId",'ProgId',$null)
        userType=[Microsoft.Win32.Registry]::GetValue("HKEY_CURRENT_USER\Software\Classes\$ext",'',$null)
    }
}
if($Report){$records | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Report -Encoding UTF8}
if($Before) {
    $previous=Get-Content -LiteralPath $Before -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach($item in ($records | Where-Object excluded)){
        $prev=$previous | Where-Object extension -eq $item.extension
        foreach($key in @('progId','executable','command','choice','choiceLatest','userType')) {
            if ($prev.$key -ne $item.$key) {throw "Excluded association changed: $($item.extension) $key"}
        }
    }
}
if($ExpectedExe) {
    $registration=Get-Item -LiteralPath 'HKCU:\Software\Forma3D\Capabilities\FileAssociations'
    foreach($item in ($records | Where-Object excluded)){
        if($item.extension -in $registration.GetValueNames()){throw "Registered for default use: $($item.extension)"}
    }
    $eligible=@($records | Where-Object {!$_.excluded})
    if($eligible.Count -ne 63 -or $registration.ValueCount -ne 63){throw "Unexpected count of model associations"}
    $bad=@($eligible | Where-Object {$_.executable -ne $ExpectedExe -or $_.command -ne ('"'+$ExpectedExe+'" "%1"')})
    "Shell resolves $($eligible.Count-$bad.Count) / $($eligible.Count) eligible formats to $ExpectedExe"
    if($bad.Count){$bad | Format-Table extension,progId,executable -AutoSize; throw "Other handlers: $($bad.extension -join ' ')"}
} else {
    $records | Where-Object {$_.progId -or $_.executable -or $_.choice -or $_.excluded} | Format-Table extension,progId,executable -AutoSize
}
