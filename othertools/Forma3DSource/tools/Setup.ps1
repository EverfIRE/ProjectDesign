[CmdletBinding()]
param([switch]$Remove,[switch]$Machine,[switch]$DesktopOnly,[switch]$SetDefaults,[switch]$StartDesktop,
      [switch]$WaitForDesktop)
$ErrorActionPreference='Stop'
if(!$Machine){. (Join-Path $PSScriptRoot 'Associations.ps1')}
$serviceName='Forma3D'
$installPath=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Forma3D'
$program=Join-Path $installPath 'Forma3D.exe'
$userFolder=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Forma3D'
$userProgram=Join-Path $userFolder 'Forma3D.exe'
$alternate=Join-Path $userFolder 'Current'
$alternateExe=Join-Path $alternate 'Forma3D.exe'
$source=Join-Path $PSScriptRoot 'App'
$stamp=Join-Path $installPath '.forma-files'
$expected='"'+$program+'" --service'
$log=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Forma3D-install.log'
function Invoke-FormaServiceControl([string]$Arguments) {
    $process=Start-Process -FilePath "$env:SystemRoot\System32\sc.exe" -ArgumentList $Arguments -Wait -PassThru -WindowStyle Hidden
    if($process.ExitCode -ne 0) { throw "Service Control Manager returned $($process.ExitCode)." }
}
function Confirm-FormaFolder([string]$Path) {
    if((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Reparse points are not allowed in the app folder. $Path"
    }
}
function Get-FormaDesktopProcess([string]$Executable) {
    # The service runs in session 0 and uses the same executable. Other
    # installations can keep running while this particular copy is updated.
    Get-Process -Name Forma3D -ErrorAction SilentlyContinue |
        Where-Object { $_.SessionId -ne 0 -and $_.Path -eq $Executable }
}
function Wait-FormaDesktopExit([string]$Executable,[switch]$Wait) {
    $windows=@(Get-FormaDesktopProcess $Executable)
    if(!$windows.Count){return}
    $reason="请先关闭正在运行的 Forma 3D 桌面窗口（进程 ID $($windows.Id -join ', ')）。程序路径为 $Executable"
    if(!$Wait){throw $reason}
    Write-Host $reason -ForegroundColor Yellow
    Write-Host '关闭窗口后安装会自动继续，无需停止 Windows 服务。按 Ctrl+C 可取消安装。'
    do {Start-Sleep -Milliseconds 400} while(Get-FormaDesktopProcess $Executable)
    Write-Host '桌面窗口已关闭，继续安装。'
}
function Invoke-FormaInstall([switch]$CurrentUser,[switch]$UseAlternate) {
    if($CurrentUser) {
        $installPath=$userFolder
        $program=$userProgram
        if($UseAlternate) {
            Confirm-FormaFolder $userFolder
            $installPath=$alternate
            $program=$alternateExe
        }
        $stamp=Join-Path $installPath '.forma-user-files'
    }
    $key="HKLM:\SYSTEM\CurrentControlSet\Services\$serviceName"
    $present=!$CurrentUser -and (Test-Path -LiteralPath $key)
    if($present -and (Get-ItemProperty -LiteralPath $key).ImagePath -ne $expected) {
        throw 'A service of the same name already exists with a different path.'
    }
    $previous=@()
    if(Test-Path -LiteralPath $installPath) {
        Confirm-FormaFolder $installPath
        if(!(Test-Path -LiteralPath $stamp)) { throw "Existing unrecognized installation folder $installPath" }
        $previous=@(Get-Content -LiteralPath $stamp -Encoding UTF8)
        # Recheck after elevation in case a new window opened during UAC.
        Wait-FormaDesktopExit $program
    }
    if($Remove) {
        if($present) {
            Stop-Service -Name $serviceName
            Invoke-FormaServiceControl 'delete Forma3D'
        }
        if(!(Test-Path -LiteralPath $stamp)) { return }
        foreach($file in $previous) {
            $target=[IO.Path]::GetFullPath((Join-Path $installPath $file))
            if(!$target.StartsWith($installPath+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Unexpected manifest entry.'}
            if(Test-Path -LiteralPath $target -PathType Leaf) {Remove-Item -LiteralPath $target -Force}
        }
        Remove-Item -LiteralPath $stamp -Force
        Get-ChildItem -LiteralPath $installPath -Directory -Recurse | Sort-Object { $_.FullName.Length } -Descending | ForEach-Object {
            if(!(Get-ChildItem -LiteralPath $_.FullName -Force)) {[IO.Directory]::Delete($_.FullName)}
        }
        if(!(Get-ChildItem -LiteralPath $installPath -Force)) {[IO.Directory]::Delete($installPath)}
        return
    }
    foreach($file in @('Forma3D.exe','Forma3D.dll','wwwroot\index.html','wwwroot\main.js','wwwroot\MX-06.glb',
        'PreserveDefaults.txt','convert.py','maya_export.py','ue_export.py','BlenderMax\import_max.py','BlenderMax\LICENSE')) {
        if(!(Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) {throw "Incomplete package, missing $file"}
    }
    if($present) {Stop-Service -Name $serviceName}
    elseif(!$CurrentUser -and [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 48321) {
        throw 'Local TCP port 48321 is already in use.'
    }
    [IO.Directory]::CreateDirectory($installPath) | Out-Null
    $files=@(Get-ChildItem -LiteralPath $source -Recurse -File | ForEach-Object {
        Confirm-FormaFolder $_.FullName
        $_.FullName.Substring($source.Length+1)
    })
    @($files + $previous | Sort-Object -Unique) | Set-Content -LiteralPath $stamp -Encoding UTF8
    foreach($file in $files) {
        $target=Join-Path $installPath $file
        $folder=Split-Path $target -Parent
        [IO.Directory]::CreateDirectory($folder) | Out-Null
        Confirm-FormaFolder $folder
        if(Test-Path -LiteralPath $target) {Confirm-FormaFolder $target}
        [IO.File]::Copy((Join-Path $source $file),$target,$true)
    }
    # Only retire stale, generated assets recorded in our previous install manifest.
    foreach($file in $previous) {
        if($file -cmatch '^wwwroot\\chunk-[A-Z0-9]{8}\.js$' -and $file -notin $files) {
            $target=Join-Path $installPath $file
            if(Test-Path -LiteralPath $target -PathType Leaf) {
                Confirm-FormaFolder $target
                Remove-Item -LiteralPath $target -Force
            }
        }
    }
    if($CurrentUser) {return}
    if(!$present) {
        $argsForSc='create Forma3D binPath= "\"'+$program+'\" --service" start= auto obj= "NT AUTHORITY\LocalService" DisplayName= "Forma 3D Preview"'
        Invoke-FormaServiceControl $argsForSc
    } else {
        Invoke-FormaServiceControl 'config Forma3D start= auto obj= "NT AUTHORITY\LocalService"'
    }
    Invoke-FormaServiceControl 'description Forma3D "Local 3D model preview and source coordinate analysis on 127.0.0.1."'
    Start-Service -Name $serviceName
    $reply=Invoke-RestMethod 'http://127.0.0.1:48321/api/status' -TimeoutSec 10
    if($reply.name -ne 'Forma3D' -or !$reply.service -or $reply.version -ne 2){throw 'The expected service did not reply.'}
}
function Set-FormaUserLinks([string]$Exe,[bool]$DeleteLinks=$false) {
    $shortcuts=@((Join-Path ([Environment]::GetFolderPath('Programs')) 'Forma 3D.lnk'),
        (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Forma 3D.lnk'))
    $shell=New-Object -ComObject WScript.Shell
    $own=@($program,$userProgram,$alternateExe,(Join-Path $source 'Forma3D.exe'))
    foreach($file in $shortcuts) {
        $link=$shell.CreateShortcut($file)
        if((Test-Path -LiteralPath $file) -and $link.TargetPath -notin $own) {continue}
        if($DeleteLinks) {
            if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file}
        } else {
            $link.TargetPath=$Exe
            $link.WorkingDirectory=Split-Path $Exe -Parent
            $link.Description='Forma 3D - Local 3D model preview'
            $link.IconLocation=$Exe+',0'
            $link.Save()
        }
    }
    # Keep every supported model in Open With, regardless of its default application.
    $app='Software\Classes\Applications\Forma3D.exe'
    $hive=[Microsoft.Win32.Registry]::CurrentUser
    $old=[Microsoft.Win32.Registry]::GetValue("HKEY_CURRENT_USER\$app\shell\open\command",'','')
    if($old -and $old -notin @($own | ForEach-Object {'"'+$_+'" "%1"'})) {return}
    if($DeleteLinks) {
        if($old) {$hive.DeleteSubKeyTree($app,$false)}
        Update-FormaAssociations -Unregister
        return
    }
    $root=$hive.CreateSubKey($app)
    $root.SetValue('FriendlyAppName','Forma 3D')
    $action=$root.CreateSubKey('shell\open\command')
    $action.SetValue('','"'+$Exe+'" "%1"')
    $types=$root.CreateSubKey('SupportedTypes')
    $formatFile=Join-Path (Split-Path $Exe -Parent) 'wwwroot\formats.txt'
    $formats=@(([IO.File]::ReadAllText($formatFile)).Split(';') | Where-Object {$_ -match '^\*\.[a-z0-9]+$'} | ForEach-Object {$_.Substring(1)})
    foreach($ext in $types.GetValueNames()){if($ext -notin $formats){$types.DeleteValue($ext)}}
    foreach($ext in $formats) {$types.SetValue($ext,'')}
    $types.Close()
    $action.Close()
    $root.Close()
    Update-FormaAssociations -Exe $Exe -Formats $formats -SetDefaults:$SetDefaults
}
$isAdmin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if($Machine) {
    if(!$isAdmin){throw 'The Windows service requires elevation.'}
    try {
        Invoke-FormaInstall
        "Forma3D OK $(Get-Date -Format s)" | Set-Content -LiteralPath $log -Encoding UTF8
        exit 0
    } catch {
        "$($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)" | Set-Content -LiteralPath $log -Encoding UTF8
        exit 1
    }
}
function Remove-FormaDesktopFiles {
    if(Get-Process -Name Forma3D -ErrorAction SilentlyContinue | Where-Object {
        $_.SessionId -ne 0 -and $_.Path -in @($userProgram,$alternateExe)
    }) { throw 'Close the installed desktop windows before uninstalling.' }
    if(Test-Path -LiteralPath (Join-Path $alternate '.forma-user-files')) {
        Invoke-FormaInstall -CurrentUser -UseAlternate
    }
    if(Test-Path -LiteralPath (Join-Path $userFolder '.forma-user-files')) {
        Invoke-FormaInstall -CurrentUser
    }
}
if($DesktopOnly) {
    if($Remove) {
        Remove-FormaDesktopFiles
        if((Test-Path -LiteralPath $stamp) -and (Test-Path -LiteralPath $program)) {Set-FormaUserLinks $program}
        else {Set-FormaUserLinks $userProgram $true}
    } else {
        # Never overwrite code or resources in use by an existing preview.
        $inUse=Get-FormaDesktopProcess $userProgram
        $destination=$userProgram
        if($inUse) {
            if(!(Test-Path -LiteralPath (Join-Path $userFolder '.forma-user-files'))) {throw 'Unrecognized user install.'}
            $destination=$alternateExe
        }
        Invoke-FormaInstall -CurrentUser -UseAlternate:([bool]$inUse)
        Set-FormaUserLinks $destination
        Write-Output "Installed $destination"
        if($StartDesktop) {Start-Process -FilePath $destination}
    }
    return
}
if($WaitForDesktop -and !$Remove) {Wait-FormaDesktopExit $program -Wait}
if($isAdmin) {
    Invoke-FormaInstall
} else {
    $launch='-NoProfile -NonInteractive -File "'+$PSCommandPath+'" -Machine'
    if($Remove) {$launch+=' -Remove'}
    $powerShell="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $before=(Get-Item -LiteralPath $log -ErrorAction SilentlyContinue).LastWriteTimeUtc
    try {
        $machineSetup=Start-Process -FilePath $powerShell -ArgumentList $launch -Verb RunAs -Wait -PassThru -WindowStyle Hidden
    } catch {
        throw "未能启动管理员安装步骤。请确认 Windows 管理员授权。$($_.Exception.Message)"
    }
    if($machineSetup.ExitCode -ne 0){
        $detail='管理员进程没有写入新的安装日志。请检查管理员权限和 PowerShell 脚本运行策略。'
        $current=Get-Item -LiteralPath $log -ErrorAction SilentlyContinue
        if($current -and $current.LastWriteTimeUtc -ne $before){
            $detail=(Get-Content -LiteralPath $log -Encoding UTF8 -Raw).Trim()
        }
        throw "Forma 3D 安装未完成（退出码 $($machineSetup.ExitCode)）。$detail`n日志位置 $log"
    }
}
if($Remove) {Remove-FormaDesktopFiles}
Set-FormaUserLinks $program $Remove.IsPresent
if(!$Remove) {
    Get-Service -Name $serviceName | Format-Table Name,Status,StartType
    Write-Output "Installed $program"
}
