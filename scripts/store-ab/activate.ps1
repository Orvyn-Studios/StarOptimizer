# Launches a packaged app the way the Start menu does (with package identity), passing arguments.
# Usage: .\activate.ps1 -Aumid 'Snow099.StarOptimizer_nfewzxn8tes42!StarOptimizer' -Arguments '--inspect=9229'
param([Parameter(Mandatory)][string]$Aumid, [string]$Arguments = '')
$ErrorActionPreference = 'Stop'
if (-not ('AbActivation' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
  int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
  int ActivateForFile(IntPtr a, IntPtr b, IntPtr c, out uint d);
  int ActivateForProtocol(IntPtr a, IntPtr b, out uint c);
}
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager { }
public static class AbActivation {
  public static uint Activate(string aumid, string args) {
    var m = (IApplicationActivationManager)new ApplicationActivationManager();
    uint pid; int hr = m.ActivateApplication(aumid, args, 0, out pid);
    if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    return pid;
  }
}
'@
}
[AbActivation]::Activate($Aumid, $Arguments)
