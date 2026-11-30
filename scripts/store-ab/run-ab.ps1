# A/B evidence for the unvirtualizedResources capability (Store policy 10.6.3, point 6).
#   A = an unpacked package layout (-ADir, default dist\store-test = 2.1.0 as submitted 2026-11-24)
#   B = same files, manifest without them; C/D = selective-exclusion variants (all made by make-variant.ps1)
# For each variant: register the package (Developer Mode, loose files), run the app's real code inside
# the package container (probe.cjs), then check the result from a normal process OUTSIDE the package.
# Every change is reverted afterwards. Only test fixtures are deleted. Output: docs\evidence\.
# Usage (normal, non-elevated PowerShell, Developer Mode on):
#   .\scripts\store-ab\run-ab.ps1 [-Variants A,B,C,D] [-Launch Activate|Invoke] [-Src <folder with the app's src\>]
# -Launch Activate (default): the app is started like from the Start menu (package identity) with
#   --inspect, and the probe runs in its main process. -Launch Invoke: Invoke-CommandInDesktopPackage.
# Without -Src the probe loads the code from the package's own app.asar.
param([ValidateSet('A', 'B', 'C', 'D')][string[]]$Variants = @('A', 'B'), [ValidateSet('Activate', 'Invoke')][string]$Launch = 'Activate', [string]$Src = '',
  [string]$ADir = 'dist\store-test', [string]$Appx = 'dist\StarOptimizer-2.1.0.appx')
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$pfn = 'Snow099.StarOptimizer_nfewzxn8tes42'
$dirA = Join-Path $repo $ADir
$dirs = @{ A = $dirA }
foreach ($v in $Variants | Where-Object { $_ -ne 'A' }) { $dirs[$v] = & (Join-Path $PSScriptRoot 'make-variant.ps1') -Variant $v -Source $dirA }
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$evidence = Join-Path $repo 'docs\evidence'
$raw = Join-Path $evidence "raw-$stamp"
New-Item -ItemType Directory -Force $raw | Out-Null

Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class AbSpi {
 [DllImport("user32.dll", EntryPoint="SystemParametersInfoW")] public static extern bool Get(uint a, uint p, out int v, uint f);
 [DllImport("user32.dll", EntryPoint="SystemParametersInfoW")] public static extern bool Set(uint a, uint p, IntPtr v, uint f);
}
'@
function Get-Animations { $v = 0; [void][AbSpi]::Get(0x1042, 0, [ref]$v, 0); [bool]$v }
function Set-Animations([bool]$on) { [void][AbSpi]::Set(0x1043, 0, [IntPtr]([int]$on), 3) }

$toggles = [ordered]@{
  transparency   = @{ key = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'; name = 'EnableTransparency'; inverted = $false }
  gameMode       = @{ key = 'HKCU\Software\Microsoft\GameBar'; name = 'AutoGameModeEnabled'; inverted = $false }
  gameCapture    = @{ key = 'HKCU\Software\Microsoft\Windows\CurrentVersion\GameDVR'; name = 'AppCaptureEnabled'; inverted = $false }
  windowsTips    = @{ key = 'HKCU\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; name = 'SubscribedContent-338389Enabled'; inverted = $false }
  backgroundApps = @{ key = 'HKCU\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications'; name = 'GlobalUserDisabled'; inverted = $true }
}
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approvedKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$startupName = 'StarOptimizerABTest'
# Control key: written by the app's PowerShell runner but in NO exclusion list, to see whether the
# package's registry writes are virtualized in general (selective exclusions) or not at all.
$controlKey = 'HKCU\Software\StarOptimizerABTest\Control'

function Read-Dword($t) {
  $p = 'Registry::' + $t.key
  if (-not (Test-Path $p)) { return @{ keyExists = $false; value = $null } }
  $v = (Get-ItemProperty -LiteralPath $p -ErrorAction SilentlyContinue).($t.name)
  @{ keyExists = $true; value = $(if ($null -eq $v) { $null } else { [int]$v }) }
}
function Reg-Query($key, $name) { (cmd.exe /c "reg query `"$key`" /v `"$name`" 2>&1" | Out-String).Trim() }
function Get-ActiveScheme { [regex]::Match((powercfg /getactivescheme | Out-String), '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}').Value }
function Get-Sha256($file) { (Get-FileHash $file -Algorithm SHA256).Hash.ToLower() }

function Invoke-Variant($label, $dir) {
  Write-Host "== Variant $label ($dir)"
  Get-AppxPackage Snow099.StarOptimizer | Remove-AppxPackage
  Add-AppxPackage -Register (Join-Path $dir 'AppxManifest.xml')
  $pkg = Get-AppxPackage Snow099.StarOptimizer
  $manifestText = Get-Content (Join-Path $dir 'AppxManifest.xml') -Raw

  # --- record originals (outside) and choose a target that differs from the current value
  $orig = [ordered]@{}; $plannedToggles = [ordered]@{}; $expected = [ordered]@{}
  foreach ($id in $toggles.Keys) {
    $t = $toggles[$id]; $o = Read-Dword $t; $orig[$id] = $o
    $w = if ($o.value -eq 0) { 1 } else { 0 }          # DWORD we expect the app to write
    $expected[$id] = $w
    $plannedToggles[$id] = if ($t.inverted) { $w -eq 0 } else { $w -eq 1 }
  }
  $origAnim = Get-Animations
  $origPower = (Get-ActiveScheme)

  # --- fixtures
  New-ItemProperty -LiteralPath $runKey -Name $startupName -Value "`"$env:SystemRoot\System32\cmd.exe`" /c exit" -PropertyType String -Force | Out-Null
  $tTemp = Join-Path $env:TEMP 'StarOptimizerABTest'
  $tLocal = Join-Path $env:LOCALAPPDATA 'StarOptimizerABTest'
  Remove-Item $tTemp, $tLocal -Recurse -Force -ErrorAction SilentlyContinue
  $fx = [ordered]@{
    tempOld  = Join-Path $tTemp 'old-file.tmp'
    tempNew  = Join-Path $tTemp 'new-file.tmp'
    crash    = Join-Path $tLocal 'CrashDumps\abtest.dmp'
    cache    = Join-Path $tLocal 'BraveSoftware\Brave-Browser\User Data\Default\Cache\Cache_Data\abtest_0'
  }
  foreach ($f in $fx.Values) { New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null; [IO.File]::WriteAllBytes($f, (New-Object byte[] 4096)) }
  foreach ($k in 'tempOld', 'crash', 'cache') { (Get-Item $fx[$k]).LastWriteTime = (Get-Date).AddDays(-3) }

  $out = Join-Path $raw "probe-$label.json"
  $plan = [ordered]@{
    output = $out; asar = Join-Path $dir 'app\resources\app.asar'; src = $Src
    toggles = $plannedToggles; startupName = $startupName; animations = -not $origAnim; powerGuid = $origPower
    cleanupLogDir = Join-Path $raw "cleanup-log-$label"
    cleanupEnv = @{ TEMP = $tTemp; LOCALAPPDATA = $tLocal; APPDATA = (Join-Path $tLocal 'Roaming'); SystemRoot = $env:SystemRoot }
    cleanupIds = @('temp', 'crash', 'brave'); fixtures = @($fx.Values)
    createdFile = Join-Path $tLocal 'created-by-app\new.txt'; controlKey = $controlKey
  }
  $planFile = Join-Path $raw "plan-$label.json"
  [IO.File]::WriteAllText($planFile, ($plan | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))

  try {
  # --- run the app's code inside the package
  $exe = Join-Path $dir 'app\StarOptimizer.exe'
  $probe = Join-Path $PSScriptRoot 'probe.cjs'
  Get-Process StarOptimizer -ErrorAction SilentlyContinue | Stop-Process -Force
  if ($Launch -eq 'Activate') {
    $appPid = & (Join-Path $PSScriptRoot 'activate.ps1') -Aumid "$pfn!StarOptimizer" -Arguments '--inspect=9229'
    $inspector = Join-Path $PSScriptRoot 'inspect-run.cjs'
    if (Get-Command node -ErrorAction SilentlyContinue) { & node $inspector 9229 $probe $planFile | Out-Null }
    else {
      # No Node on the machine (e.g. a clean VM): use the package's own Electron as Node, outside the package.
      $env:ELECTRON_RUN_AS_NODE = '1'; try { & $exe $inspector 9229 $probe $planFile | Out-Null } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE }
    }
  } else {
    Invoke-CommandInDesktopPackage -PackageFamilyName $pfn -AppId StarOptimizer -Command "$env:SystemRoot\System32\cmd.exe" -Args "/c set ELECTRON_RUN_AS_NODE=1&& `"$exe`" `"$probe`" `"$planFile`""
  }
  $deadline = (Get-Date).AddMinutes(3)
  while (-not (Test-Path "$out.done")) { if ((Get-Date) -gt $deadline) { throw "Probe $label timed out" }; Start-Sleep -Milliseconds 500 }
  Get-Process StarOptimizer -ErrorAction SilentlyContinue | Stop-Process -Force
  $inside = Get-Content $out -Raw -Encoding UTF8 | ConvertFrom-Json

  # --- observe from OUTSIDE the package
  $outside = [ordered]@{ toggles = [ordered]@{}; regQuery = [ordered]@{} }
  foreach ($id in $toggles.Keys) {
    $t = $toggles[$id]; $now = Read-Dword $t
    $outside.toggles[$id] = [ordered]@{ before = $orig[$id].value; expected = $expected[$id]; after = $now.value; changed = ($now.value -eq $expected[$id]) }
    $outside.regQuery[$id] = Reg-Query $t.key $t.name
  }
  $ap = (Get-ItemProperty -LiteralPath $approvedKey -ErrorAction SilentlyContinue).$startupName
  $outside.startup = [ordered]@{ approvedBytes = $(if ($ap) { ($ap | ForEach-Object { '{0:x2}' -f $_ }) -join ' ' } else { $null }); disabled = [bool]($ap -and ($ap[0] -band 1)) }
  $outside.regQuery.startup = Reg-Query 'HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' $startupName
  $outside.spi = [ordered]@{ before = $origAnim; requested = -not $origAnim; after = (Get-Animations) }
  $outside.spi.changed = ($outside.spi.after -eq $outside.spi.requested)
  $outside.power = [ordered]@{ before = $origPower; after = (Get-ActiveScheme) }
  $outside.files = [ordered]@{}
  foreach ($k in $fx.Keys) { $outside.files[$k] = [ordered]@{ path = $fx[$k]; existsOutside = (Test-Path $fx[$k]) } }
  $outside.controlKey = [ordered]@{ existsOutside = (Test-Path ('Registry::' + $controlKey)); regQuery = (Reg-Query $controlKey 'Probe') }
  $outside.files.createdByApp = [ordered]@{ path = $plan.createdFile; existsOutside = (Test-Path $plan.createdFile) }
  $outside.privateHive = Test-Path (Join-Path $env:LOCALAPPDATA "Packages\$pfn\SystemAppData\Helium\User.dat")
  $outside.localCacheFiles = @(Get-ChildItem (Join-Path $env:LOCALAPPDATA "Packages\$pfn\LocalCache") -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName.Substring($env:LOCALAPPDATA.Length) })
  } finally {
  # --- revert everything (outside), even if the probe failed
  foreach ($id in $toggles.Keys) {
    $t = $toggles[$id]; $o = $orig[$id]; $p = 'Registry::' + $t.key
    if (-not $o.keyExists) { Remove-Item -LiteralPath $p -Recurse -ErrorAction SilentlyContinue }
    elseif ($null -eq $o.value) { Remove-ItemProperty -LiteralPath $p -Name $t.name -ErrorAction SilentlyContinue }
    else { Set-ItemProperty -LiteralPath $p -Name $t.name -Value $o.value -Type DWord }
  }
  Remove-ItemProperty -LiteralPath $approvedKey -Name $startupName -ErrorAction SilentlyContinue
  Remove-ItemProperty -LiteralPath $runKey -Name $startupName -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath 'Registry::HKCU\Software\StarOptimizerABTest' -Recurse -ErrorAction SilentlyContinue
  Set-Animations $origAnim
  Remove-Item $tTemp, $tLocal -Recurse -Force -ErrorAction SilentlyContinue
  $restored = [ordered]@{ animations = ((Get-Animations) -eq $origAnim) }
  foreach ($id in $toggles.Keys) { $restored[$id] = ((Read-Dword $toggles[$id]).value -eq $orig[$id].value) }
  $restored.power = ((Get-ActiveScheme) -eq $origPower)
  }

  [ordered]@{
    label = $label; launch = $Launch; dir = $dir; packageVersion = $pkg.Version; packageFullName = $pkg.PackageFullName
    manifestSha256 = Get-Sha256 (Join-Path $dir 'AppxManifest.xml'); asarSha256 = Get-Sha256 (Join-Path $dir 'app\resources\app.asar')
    hasCapability = $manifestText -match 'unvirtualizedResources'; hasDesktop6 = $manifestText -match 'desktop6:RegistryWriteVirtualization'; hasExcludedKeys = $manifestText -match 'virtualization:ExcludedKeys'
    inside = $inside; outside = $outside; restored = $restored
  }
}

$results = @()
try {
  foreach ($v in $Variants) { $results += Invoke-Variant $v $dirs[$v] }
} finally {
  # Leave the machine as it was: variant A registered.
  Get-AppxPackage Snow099.StarOptimizer | Remove-AppxPackage
  Add-AppxPackage -Register (Join-Path $dirA 'AppxManifest.xml')
}
$results | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $raw 'results.json') -Encoding UTF8

# Hash of the submitted .appx and of the app.asar inside it (to show the test layout is the same build).
Add-Type -AssemblyName System.IO.Compression.FileSystem
$appx = Join-Path $repo $Appx
$zip = [IO.Compression.ZipFile]::OpenRead($appx)
try {
  $entry = $zip.Entries | Where-Object { $_.FullName -eq 'app/resources/app.asar' }
  $s = $entry.Open(); try { $asarInAppx = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($s)) -replace '-', '').ToLower() } finally { $s.Dispose() }
} finally { $zip.Dispose() }
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$meta = [ordered]@{
  date = (Get-Date).ToString('yyyy-MM-dd HH:mm zzz'); windows = "$($cv.ProductName) $($cv.DisplayVersion) build $($cv.CurrentBuild).$($cv.UBR)"
  appx = ($Appx -replace '\\', '/'); appxSha256 = Get-Sha256 $appx; asarInAppxSha256 = $asarInAppx
  # System-wide exclusion lists shipped with this Windows build (observed, not a documented contract).
  systemExcludedKeys = @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\AppModel\RegistryWriteVirtualization\ExcludedKeys' -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName })
  systemExcludedDirectories = @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\AppModel\FileSystemWriteVirtualization\ExcludedDirectories' -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName }) + @((Get-Item 'HKLM:\SOFTWARE\Microsoft\AppModel\FileSystemWriteVirtualization\ExcludedDirectories' -ErrorAction SilentlyContinue).Property)
  appModelTree = @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\AppModel' -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
}
$meta | ConvertTo-Json | Set-Content (Join-Path $raw 'meta.json') -Encoding UTF8
Write-Host "Raw evidence: $raw"
