# StarOptimizer: justification for `unvirtualizedResources`

Product ID 9NN60H8MJMT5 · Publisher Snow099 · Package 2.1.1. This document answers the seven points in the certification report of 30 Nov 2026, under the same headings. Everything below can be checked in the public source code: https://github.com/Orvyn-Studios/StarOptimizer/tree/feature/orvyn-staroptimizer-2 (file references are given in each section). The measured A/B evidence is in [`docs/evidence/AB_TEST_2026-11-30.md`](evidence/AB_TEST_2026-11-30.md).

## Summary

StarOptimizer changes a fixed set of the current user's Windows preferences, always after the user confirms a preview. With registry write virtualization on, five of those values never reach Windows: they are written to the package's private hive, and the app wrongly reports success. We measured this. The capability is requested **only** so that these five HKCU keys are written for real:

| HKCU key | Value(s) written |
|---|---|
| `Software\Microsoft\GameBar` | `AutoGameModeEnabled` |
| `Software\Microsoft\Windows\CurrentVersion\GameDVR` | `AppCaptureEnabled` |
| `Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager` | `SubscribedContent-338389Enabled` |
| `Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications` | `GlobalUserDisabled` |
| `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run` | the approval flag of an existing startup entry |

Everything else the app does was measured to work **without** the capability (section "Technical necessity").

## 1. Capability eligibility

The documented purpose of disabling write virtualization is to let a packaged desktop app write to locations that must be visible outside the package (see [Flexible virtualization](https://learn.microsoft.com/en-us/windows/msix/desktop/flexible-virtualization)). That is exactly StarOptimizer's case. The values above are ordinary per-user Windows settings that Windows itself (Game Mode, Game Bar capture, tips, background apps, the startup list shared with Task Manager) reads from the real HKCU. A virtualized copy has no effect on Windows.

The request is scoped as narrowly as the platform allows:
- **Selective exclusions** (`virtualization:ExcludedKeys`) list only the five keys above. On the tested Windows 11 build, every other registry write from the package stays virtualized (measured with a control key).
- **HKCU only.** No HKLM, no elevation, no helper process.
- **Fixed catalogue.** Keys, values and paths are constants compiled into the app (section 4.1).

## 2. Registry access

### Manifest (`build/appxmanifest.xml`, package 2.1.1)

```xml
<Package ... xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
             xmlns:desktop6="http://schemas.microsoft.com/appx/manifest/desktop/windows10/6"
             xmlns:virtualization="http://schemas.microsoft.com/appx/manifest/virtualization/windows10"
             IgnorableNamespaces="desktop6 rescap virtualization">
  <Properties>
    ...
    <desktop6:RegistryWriteVirtualization>disabled</desktop6:RegistryWriteVirtualization>
    <desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>
    <virtualization:RegistryWriteVirtualization>
      <virtualization:ExcludedKeys>
        <virtualization:ExcludedKey>HKEY_CURRENT_USER\Software\Microsoft\GameBar</virtualization:ExcludedKey>
        <virtualization:ExcludedKey>HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\GameDVR</virtualization:ExcludedKey>
        <virtualization:ExcludedKey>HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager</virtualization:ExcludedKey>
        <virtualization:ExcludedKey>HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications</virtualization:ExcludedKey>
        <virtualization:ExcludedKey>HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run</virtualization:ExcludedKey>
      </virtualization:ExcludedKeys>
    </virtualization:RegistryWriteVirtualization>
  </Properties>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <rescap:Capability Name="unvirtualizedResources" />
  </Capabilities>
```

Why the general `desktop6` form is still declared next to the selective one: see section 5.

### Every HKCU value the app may write

Nothing is ever deleted from the registry. A value is only written after the user confirms it in a preview that shows the current and new value. A key is created only if it does not exist (`New-Item` without `-Force`, so existing keys are never recreated). Source: `src/tools.cjs` (`TOGGLES`, `setToggle`, `setStartup`) and `src/system.cjs` (`setVisual`).

| Key (all under HKCU) | Value | Type | Written values | Needs the capability? (measured) |
|---|---|---|---|---|
| `Software\Microsoft\GameBar` | `AutoGameModeEnabled` | REG_DWORD | 0 / 1 | **yes** |
| `Software\Microsoft\Windows\CurrentVersion\GameDVR` | `AppCaptureEnabled` | REG_DWORD | 0 / 1 | **yes** |
| `Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager` | `SubscribedContent-338389Enabled` | REG_DWORD | 0 / 1 | **yes** |
| `Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications` | `GlobalUserDisabled` | REG_DWORD | 0 / 1 | **yes** |
| `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run` | name of an **existing** value under `HKCU\...\CurrentVersion\Run` | REG_BINARY (12 bytes) | `02 00…` (enabled) or `03 00 00 00` + FILETIME (disabled), the format Task Manager uses | **yes** |
| `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize` | `EnableTransparency` | REG_DWORD | 0 / 1 | **no**: reaches HKCU without it; not in `ExcludedKeys` |

Indirect writes made by Windows itself: the three animation settings are changed through the documented `SystemParametersInfoW` API (`SPI_SETCLIENTAREAANIMATION` 0x1043, `SPI_SETMENUANIMATION` 0x1003, `SPI_SETCOMBOBOXANIMATION` 0x1005, flags `SPIF_UPDATEINIFILE | SPIF_SENDCHANGE`). Windows saves them under `HKCU\Control Panel\Desktop`, and the app never writes that key directly. This was measured to work without the capability.

The app never writes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`. It reads it to list startup apps, and only toggles their approval flag above.

## 3. File-system access

Source: `src/tools.cjs` (`cleanupTargets`, `walk`, `createCleanup`). The user selects categories after a preview with sizes. Then only regular files are deleted, with `unlink`, and emptied subfolders are removed with a non-recursive `rmdir`.

| Category | Location | Rule |
|---|---|---|
| Temporary files | `%TEMP%` (the current user's temp folder) | files older than 24 h; locked/in-use files are skipped |
| Crash dumps | `%LOCALAPPDATA%\CrashDumps` | all files |
| Chrome cache | `%LOCALAPPDATA%\Google\Chrome\User Data\<Default\|Profile N\|Guest Profile>\{Cache\Cache_Data, Code Cache, GPUCache}` | only while `chrome` is not running |
| Edge cache | `%LOCALAPPDATA%\Microsoft\Edge\User Data\<profile>\{same three folders}` | only while `msedge` is not running |
| Brave cache | `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\<profile>\{same three folders}` | only while `brave` is not running |
| Discord cache | `%APPDATA%\discord\{Cache\Cache_Data, Code Cache, GPUCache}` | only while `discord` is not running |
| Explorer thumbnails | `%LOCALAPPDATA%\Microsoft\Windows\Explorer\thumbcache_*.db` | top level only, files matching the pattern |
| Recycle Bin | current user's Recycle Bin (not under AppData) | emptied with `Clear-RecycleBin` (Shell API), only if selected |

Safety rules in the file walker: it never follows symbolic links or junctions, and only enters folders whose resolved real path stays inside the resolved root. It stops after 300,000 entries and never deletes a folder that still has files in it.

**Measured on Windows 11 build 26300:** deleting existing files under `%TEMP%`, `%LOCALAPPDATA%\…\CrashDumps` and a browser `Cache_Data` folder reached the disk with **and** without the capability. The cleanup does not need `unvirtualizedResources` on that build, and we do not claim it does. `desktop6:FileSystemWriteVirtualization` stays declared as in previous versions because Windows 10 has not been measured. No `virtualization:ExcludedDirectories` are declared.

## 4. Technical necessity

| Operation | Mechanism | Uses the capability? |
|---|---|---|
| 4 DWORD preferences + `StartupApproved\Run` flag | PowerShell `Set-ItemProperty` from the app (child process in the package) | **Yes.** Without it these writes land in the package hive, Windows never sees them, and the app's read-back reports success. Measured. |
| `EnableTransparency` | same | No (measured: reaches HKCU without it) |
| Animations | `SystemParametersInfoW` (Windows writes the setting) | No (measured) |
| Active power plan | `powercfg.exe /setactive <GUID>` | No (measured exit code 0 without it; only one plan exists on the test PC, so a switch between two plans was not measured) |
| Battery report | `powercfg.exe /batteryreport /xml /output %TEMP%\…`, read, delete | No (measured) |
| Cleanup deletions | `unlink` / `rmdir` in the main process | No on build 26300 (measured); Windows 10 not measured |

### 4.1 Fixed catalogue, not dynamic targets

Every registry key and value, SPI action, cleanup root and process name above is a constant compiled into the app. Nothing is downloaded, and the app makes no network requests. Neither the user nor the UI can supply a path, key or value. The UI talks to the main process through IPC. The IPC accepts only identifiers that are looked up in these constant tables (`src/optimizer.cjs` `valid`, `src/tools.cjs` `TOGGLES` / `cleanupTargets`). The two parameters that come from the system are re-validated against the live system before use:

- the power plan GUID must match a plan returned by `powercfg /list`;
- the startup entry name must match an existing value under `HKCU\...\CurrentVersion\Run`. It is passed to PowerShell base64-encoded, never interpolated as code.

## 5. Alternative solutions

- **Standard APIs.** We are not aware of a documented Windows API that sets Game Mode, Game Bar background capture, the "tips and suggestions" notification or the background-apps switch for the current user. Windows Settings stores them in the HKCU values above, which is what the app writes. For startup apps, the documented `Windows.ApplicationModel.StartupTask` API manages only the calling package's own startup tasks, not other applications' entries. The app uses the same `StartupApproved\Run` flag that Task Manager uses.
- **Selective exclusions.** Adopted in 2.1.1: `ExcludedKeys` lists only the five keys. On the tested build (Windows 11 26300), this declaration took precedence over the general `desktop6` form. The five keys reached HKCU, and a control key outside the list stayed virtualized. Microsoft's documentation gives three different starting points for the selective syntax: Windows 11 (Flexible virtualization page), "Windows 10, version 2004" and "Minimum OS Version: Windows 10 (Build 20348)" (schema pages). The package supports Windows 10 1903 (build 18362) and later, so the general `desktop6:RegistryWriteVirtualization` form is kept for versions that ignore the selective one. Its behaviour on Windows 10 has not been measured by us.
- **No HKLM, no elevated helper, no service.** Everything runs as the current user at medium integrity (section 7.2).

## 6. Testing evidence

Full method, package hashes and raw data: [`docs/evidence/AB_TEST_2026-11-30.md`](evidence/AB_TEST_2026-11-30.md). Scripts: `scripts/store-ab/`.

Steps to reproduce (Developer Mode, normal user):
1. Unpack `StarOptimizer-2.1.1.appx` to `dist\store-test-2.1.1` (A).
2. `scripts\store-ab\run-ab.ps1 -Variants A,B -ADir dist\store-test-2.1.1 -Appx dist\StarOptimizer-2.1.1.appx`. B is generated from A by `make-variant.ps1` (manifest without the capability, the `desktop6` properties and `ExcludedKeys`; every other file identical).
3. For each variant, the script registers the package and starts it like the Start menu does. It runs the app's own functions inside it, then reads the result with `reg query` / `Test-Path` from a normal process outside the package. Afterwards it restores every value.

Results, Windows 11 Home 26H2 build 26300.9974, package 2.1.1 (two runs, identical):

| Operation | With capability (A) | Without (B) |
|---|---|---|
| 4 DWORD values | reach HKCU | **stay in the package hive; the app reports success** |
| Disable a startup entry (`StartupApproved\Run`) | reaches HKCU (`03 00 00 00` + FILETIME) | **value absent in HKCU; the app reports "disabled"** |
| Control key outside `ExcludedKeys` | stays virtualized | stays virtualized |
| `EnableTransparency`, SPI animations, powercfg, battery report | work | work |
| File deletions in `%TEMP%` / `%LOCALAPPDATA%` test folders | reach the disk | reach the disk |

Not tested: Windows 10 and Windows 11 builds other than 26300.

## 7. Restoration and uninstall

### 7.1 Reversible vs. permanent

- **Reversible:** every registry setting in section 2 and the power plan. Before each write, the app saves a journal entry with the original value. After writing, it reads the value back and checks it. If any step fails, the changes already made are rolled back automatically. The user can restore the original values at any time from History. A restore only writes if the current value still equals the value StarOptimizer set (or the original). If another program changed it, the app refuses to overwrite it and tells the user. Startup-app toggles are reversed from the same screen or from Task Manager.
- **Permanent:** every file deletion in section 3, including emptying the Recycle Bin. Files are not moved to the Recycle Bin. The UI states before deletion that they cannot be recovered.

### 7.2 Process model

There is **no elevated helper**. The package declares no elevation and the app never requests it: no `runas`, no `requireAdministrator`, no service, no COM elevation. Everything runs as the current user at medium integrity, inside the package.

- The **main process** (`src/main.cjs`) does all the work. The **renderer** is sandboxed (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`) and can only call named IPC handlers. Each handler checks that the sender is the app's own main frame and page URL, and validates every argument.
- For reads and the writes above, the main process starts short-lived inbox child processes with fixed arguments: `powershell.exe -NoProfile -NonInteractive -EncodedCommand <script built from the constant tables>` and `powercfg.exe` (`/list`, `/setactive <validated GUID>`, `/batteryreport /xml /output <temp file>`, which the app deletes right after reading). Each one has a 30-second timeout and exits when done.
- **Lifetime:** nothing stays running after the window closes, and there is no persistent component. No service, scheduled task, startup entry, tray icon or background process is ever installed.

### 7.3 What the app never touches

- **HKLM writes:** none. The app never opens HKLM for writing.
- **Windows, Program Files, ProgramData or other system directories:** never modified.
- **Services, scheduled tasks, DNS/network settings, firewall rules, Defender/security settings, certificates:** never read for change, never modified.
- **Startup entries:** only the per-user enable/disable flag in `StartupApproved\Run`, the same action as Task Manager's Enable/Disable. Entries are never created, edited or removed.
- **Power plans:** the app only selects which **existing** plan is active. Plans are never created, duplicated, edited or deleted.
- **Unrelated third-party application data:** none, except the disposable cache folders of Chrome, Edge, Brave and Discord listed in section 3. They are deleted only when the user selects that category and while that app is closed. Profiles, cookies, history, passwords, bookmarks and messages are never touched.

### 7.4 Backup/history: location, formats, retention, tamper protection

- **Location:** the package's own data folder, `%LOCALAPPDATA%\Packages\Snow099.StarOptimizer_nfewzxn8tes42\LocalState` (set in `src/main.cjs`). It is per user, and Windows removes it on uninstall.
- **Files and formats (UTF-8 JSON):**
  - `optimization-journal.json`: per operation, id, timestamp, status, and per setting key, before value, after value and state;
  - `cleanup-log.json`: date, bytes freed, file counts and categories;
  - `measurements.json`: CPU/memory samples the user chose to record;
  - Electron `Local Storage`: theme, mode and device-type preferences.
- **Retention:** journal: every entry that can still be restored, plus the latest 100 finished entries. Cleanup log: latest 100. Measurements: latest 50.
- **Integrity:** writes are atomic (write to `.tmp`, flush, rename). On every read the journal is schema-validated: GUIDs, ISO dates, known statuses, only known setting keys, and values of the right type (boolean or power-plan GUID). If the file is corrupt or has been edited into anything invalid, the app makes **no** further changes and tells the user. Because only catalogue keys and typed values are accepted, an edited journal cannot make the app write any other key, path or value. Restores also check the live value first (section 7.1).

### 7.5 Crashes, interrupted changes, update, uninstall

- **Crash or interruption:** the journal entry is saved as `pending` **before** Windows is touched, and each setting's state (`writing` / `applied`) is saved as it goes. On the next launch, History shows the entry as "Operación interrumpida" (interrupted) and offers recovery. Until it is resolved, no new changes are allowed. A failed automatic rollback is shown as "Requiere recuperación" (needs recovery) with a retry button.
- **App update:** the LocalState data folder is kept across updates, so History and restore keep working.
- **Uninstall:** Windows removes the package and its LocalState folder. Nothing else is left behind: no service, task, startup entry or file of the app. The user's Windows settings stay as the user last chose, since they are ordinary per-user preferences. The documentation tells users to restore them from History before uninstalling if they want to. All of them can also be changed in Windows Settings or Task Manager.

### 7.6 User-facing documentation

Persistence, restoration and complete removal are documented for users (Spanish and English) at:
https://github.com/Orvyn-Studios/StarOptimizer/blob/feature/orvyn-staroptimizer-2/docs/CHANGES_AND_REMOVAL.md

The same information is summarised in the app's privacy policy and in the Store description.
