# Builds a manifest variant of the registered test layout (variant A = the package as submitted).
# Only AppxManifest.xml changes; every other file is identical.
#   B: no unvirtualizedResources capability, no desktop6 Registry/FileSystemWriteVirtualization.
#   C: A + selective registry exclusions (virtualization:RegistryWriteVirtualization/ExcludedKeys).
#   D: capability + selective registry exclusions only (no desktop6 properties).
# Usage: .\make-variant.ps1 -Variant B|C|D [-Source dist\store-test] [-Target dist\store-test-<v>]
param(
  [Parameter(Mandatory)][ValidateSet('B', 'C', 'D')][string]$Variant,
  [string]$Source = (Join-Path $PSScriptRoot '..\..\dist\store-test'),
  [string]$Target = (Join-Path $PSScriptRoot "..\..\dist\store-test-$($Variant.ToLower())")
)
$ErrorActionPreference = 'Stop'
# The keys StarOptimizer writes that Windows virtualizes (EnableTransparency/Themes\Personalize is not
# requested: the A/B test showed it reaches HKCU without the capability).
$excludedKeys = @(
  'HKEY_CURRENT_USER\Software\Microsoft\GameBar',
  'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\GameDVR',
  'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager',
  'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications',
  'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
)
$Source = (Resolve-Path $Source).Path
if (Test-Path $Target) { Remove-Item $Target -Recurse -Force }
Copy-Item $Source $Target -Recurse
$manifest = Join-Path $Target 'AppxManifest.xml'
$text = [IO.File]::ReadAllText($manifest)

function Remove-Pattern([string]$p) {
  if (-not [regex]::IsMatch($script:text, $p)) { throw "Pattern not found in manifest: $p" }
  $script:text = [regex]::Replace($script:text, $p, '')
}
$cap = '\s*<rescap:Capability Name="unvirtualizedResources"\s*/>'
$d6 = @('\s*<desktop6:RegistryWriteVirtualization>disabled</desktop6:RegistryWriteVirtualization>',
        '\s*<desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>')

$selective = '(?s)\s*<virtualization:RegistryWriteVirtualization>.*?</virtualization:RegistryWriteVirtualization>'
if ($Variant -eq 'B') {
  Remove-Pattern $cap
  # Packages up to 2.1.0-style manifests declare the general desktop6 form; 2.1.1 does not.
  $d6 | Where-Object { [regex]::IsMatch($text, $_) } | ForEach-Object { Remove-Pattern $_ }
  # 2.1.1+ also declares selective exclusions, which require the capability: drop them too.
  if ([regex]::IsMatch($text, $selective)) { Remove-Pattern $selective }
}
if ($Variant -in 'C', 'D' -and [regex]::IsMatch($text, $selective)) { throw "Source already declares selective exclusions; variants C/D only apply to a 2.1.0-style manifest." }
if ($Variant -eq 'D') { $d6 | ForEach-Object { Remove-Pattern $_ } }
if ($Variant -in 'C', 'D') {
  $ns = 'xmlns:virtualization="http://schemas.microsoft.com/appx/manifest/virtualization/windows10"'
  $text = $text -replace '(<Package\b)', "`$1 $ns"
  $text = $text -replace 'IgnorableNamespaces="([^"]*)"', 'IgnorableNamespaces="$1 virtualization"'
  $keys = ($excludedKeys | ForEach-Object { "        <virtualization:ExcludedKey>$_</virtualization:ExcludedKey>" }) -join "`r`n"
  $block = "    <virtualization:RegistryWriteVirtualization>`r`n      <virtualization:ExcludedKeys>`r`n$keys`r`n      </virtualization:ExcludedKeys>`r`n    </virtualization:RegistryWriteVirtualization>`r`n  </Properties>"
  if ($text -notmatch '</Properties>') { throw 'No </Properties> in manifest' }
  $text = $text -replace '\s*</Properties>', "`r`n$block"
}
[IO.File]::WriteAllText($manifest, $text, [Text.UTF8Encoding]::new($false))
# The block map and signature describe the original manifest; loose-file registration does not need them.
Remove-Item (Join-Path $Target 'AppxBlockMap.xml'), (Join-Path $Target 'AppxSignature.p7x') -ErrorAction SilentlyContinue
(Resolve-Path $Target).Path
