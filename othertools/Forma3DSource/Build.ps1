[CmdletBinding()]
param([switch]$Restore)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    if($Restore -or !(Test-Path -LiteralPath node_modules)){
        npm.cmd ci --no-audit --no-fund
        if($LASTEXITCODE){throw 'npm ci failed'}
    }
    $hasLocalTests=Test-Path -LiteralPath tests -PathType Container
    if($hasLocalTests){
        npm.cmd test
        if($LASTEXITCODE){throw 'Coordinate or material checks failed'}
    }
    npm.cmd run build
    if($LASTEXITCODE){throw 'Web app build failed'}
    if($hasLocalTests){
        node --test tests/rig.test.mjs
        if($LASTEXITCODE){throw 'Skinning checks failed'}
    }
    dotnet publish app -f net9.0-windows -c Release --self-contained false -p:PublishReadyToRun=true -o out/package/App -v minimal
    if($LASTEXITCODE){throw 'Publish failed'}
    # dotnet publish is incremental, but the generated chunks have content hashes.
    $web=Join-Path $PSScriptRoot 'out\package\App\wwwroot'
    if((Get-Item -LiteralPath $web).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected web root'}
    foreach($file in (Get-ChildItem -LiteralPath $web -File -Filter 'chunk-*.js')) {
        if($file.DirectoryName -eq $web -and $file.Name -cmatch '^chunk-[A-Z0-9]{8}\.js$' -and
           !(Test-Path -LiteralPath (Join-Path "$PSScriptRoot\app\wwwroot" $file.Name))) {
            Remove-Item -LiteralPath $file.FullName
        }
    }
    Copy-Item -LiteralPath tools/Setup.ps1,tools/Associations.ps1,tools/PreserveDefaults.txt,tools/Install.cmd,tools/Install-Desktop.cmd,tools/DefaultApps.url,tools/Uninstall.cmd -Destination out/package -Force
    if(Test-Path -LiteralPath README.md){Copy-Item -LiteralPath README.md -Destination out/package -Force}
    $check=Start-Process -FilePath '.\out\package\App\Forma3D.exe' -ArgumentList '--test-probe' -WindowStyle Hidden -PassThru -Wait
    if($check.ExitCode){throw 'Metadata checks failed'}
    Compress-Archive -Path out/package/* -DestinationPath out/Forma3D-win-x64.zip -Force
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stream=[IO.File]::Open((Join-Path $PSScriptRoot 'out\Forma3D-source.zip'),[IO.FileMode]::Create)
    try {
        $archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach($item in @('Build.ps1','Build.sh','Install-mac.sh','README.md','package-lock.json','package.json','.gitignore','app','mac','tools','ui')){
                foreach($entry in (Get-ChildItem -LiteralPath $item -Recurse -File -Force)){
                    $part=$entry.FullName.Substring($PSScriptRoot.Length+1).Replace('\','/')
                    if($part -match '^app/(bin|obj|wwwroot)/|__pycache__/|\.pyc$|\.user$'){continue}
                    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$entry.FullName,'Forma3D/'+$part,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
                }
            }
        } finally {$archive.Dispose()}
    } finally {$stream.Dispose()}
} finally {Pop-Location}
