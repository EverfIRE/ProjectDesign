[CmdletBinding()]
param([string]$Exe)
$ErrorActionPreference='Stop'
if(!$Exe) {
    $command=(Get-Item -LiteralPath 'HKCU:\Software\Classes\Applications\Forma3D.exe\shell\open\command').GetValue('')
    if($command -notmatch '^"(.+\\Forma3D\.exe)" "%1"$'){throw 'Unexpected application registration'}
    $Exe=$Matches[1]
}
$folder=Join-Path $PSScriptRoot ('..\artifacts\Shell-'+[guid]::NewGuid().ToString('N'))
$folder=[IO.Directory]::CreateDirectory($folder).FullName
$report=Join-Path $folder 'handlers.json'
& (Join-Path $PSScriptRoot 'associations.ps1') -Report $report | Out-Null
$handlers=Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
foreach($name in 'block.glb','block.fbx','block.stl','test.3mf') {
    $ext=[IO.Path]::GetExtension($name)
    $handler=$handlers | Where-Object extension -eq $ext
    if($handler.executable -ne $Exe -or $handler.command -ne ('"'+$Exe+'" "%1"')){throw "Check Windows default: $ext"}
    $run=[IO.Directory]::CreateDirectory((Join-Path $folder $name)).FullName
    $model=Join-Path $run (([char]0x6a21).ToString()+[char]0x578b+' (sample 01)'+$ext)
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "..\artifacts\samples\$name") -Destination $model
    try {
        $env:FORMA_TEST_SHELL_FILE=$model
        $env:FORMA_TEST_SHELL_DIR=$run
        $proc=Start-Process -FilePath $model -PassThru -WindowStyle Hidden
        if(!$proc -or !$proc.WaitForExit(35000) -or $proc.ExitCode -ne 0){throw "Shell launch failed: $ext"}
        $info=Get-Content -LiteralPath (Join-Path $run 'preview.png.txt') -Raw -Encoding UTF8
        if(!$info.Contains([IO.Path]::GetFileName($model))){throw "Incorrect shell argument: $ext"}
        "PASS Windows shell: $model"
    } finally {
        Remove-Item Env:\FORMA_TEST_SHELL_DIR -ErrorAction SilentlyContinue
        Remove-Item Env:\FORMA_TEST_SHELL_FILE -ErrorAction SilentlyContinue
    }
}
