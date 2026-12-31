# Keyboard, windows and screenshots for windows-e2e.mjs
param([string]$do, [string]$arg)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string Front() { var s = new StringBuilder(200); GetWindowText(GetForegroundWindow(), s, 200); return s.ToString(); }
}
"@
[void][W]::SetProcessDPIAware()
function Box { $h = [W]::FindWindow([NullString]::Value, "Log"); $h -ne [IntPtr]::Zero -and [W]::IsWindowVisible($h) }
switch ($do) {
  "front" { [W]::Front() }
  "visible" { Box }
  "close" { [void][W]::PostMessage([W]::FindWindow([NullString]::Value, $arg), 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  "activate" { [void](New-Object -ComObject WScript.Shell).AppActivate($arg) }
  "hotkey" {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    foreach ($k in 0x11, 0x12, 0x4C) { [W]::keybd_event($k, 0, 0, [UIntPtr]::Zero) }
    foreach ($k in 0x4C, 0x12, 0x11) { [W]::keybd_event($k, 0, 2, [UIntPtr]::Zero) }
    while ($sw.ElapsedMilliseconds -lt 5000) { if ((Box) -and [W]::Front() -eq "Log") { "ms=" + $sw.ElapsedMilliseconds; exit }; Start-Sleep -Milliseconds 5 }
    "not shown; front=" + [W]::Front()
  }
  "keys" { [System.Windows.Forms.SendKeys]::SendWait($arg) }
  "shot" {
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object Drawing.Bitmap $b.Width, $b.Height
    [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $i.Save($arg)
  }
}
