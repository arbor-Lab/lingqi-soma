# hide_smapi_console.ps1 -- hide the SMAPI console window while leaving the game window visible.
# ASCII only (PS 5.1).
param([int]$ProcessId = 0)

if ($ProcessId -le 0) {
    $proc = Get-Process StardewModdingAPI -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proc) { Write-Host 'SMAPI not running'; exit 0 }
    $ProcessId = $proc.Id
}

Add-Type -Namespace Win -Name Api -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder lpClassName, int nMaxCount);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
'@

$hidden = 0
$callback = [Win.Api+EnumWindowsProc]{
    param($hWnd, $lParam)
    $pid2 = 0
    [Win.Api]::GetWindowThreadProcessId($hWnd, [ref]$pid2) | Out-Null
    if ($pid2 -eq $ProcessId) {
        $sb = New-Object System.Text.StringBuilder 256
        [Win.Api]::GetClassName($hWnd, $sb, 256) | Out-Null
        $cls = $sb.ToString()
        if ($cls -eq 'ConsoleWindowClass') {
            [Win.Api]::ShowWindow($hWnd, 0) | Out-Null
            $script:hidden++
        }
    }
    return $true
}
[Win.Api]::EnumWindows($callback, [IntPtr]::Zero) | Out-Null
Write-Host "hidden $hidden console window(s) for pid $ProcessId"
