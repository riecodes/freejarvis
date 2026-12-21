# Windows GUI control for Jarvis. Claude Code's computer use runs only on macOS in the CLI, so on Windows
# Jarvis looks with screenshots and acts with these commands:
#   gui.ps1 shot [file]         screenshot of the whole screen (default tmp\screen.png), physical pixels
#   gui.ps1 windows             visible windows: handle, process, title
#   gui.ps1 open <app> [args]   start an app and bring its new window to the front
#   gui.ps1 focus <title>       bring the first window whose title contains <title> to the front
#   gui.ps1 type <text>         type text into the window in front
#   gui.ps1 keys <keys>         send keys in SendKeys notation: ^n (Ctrl+N), {ENTER}, %{F4} (Alt+F4)
#   gui.ps1 click <x> <y>       left click at screenshot coordinates
# Named controls, through Windows UI Automation (no screenshot needed; rects are screenshot pixels too):
#   gui.ps1 controls [@ <title>]        the window's visible named controls: type | name | x,y,w,h
#   gui.ps1 press <name> [@ <title>]    press the control with that name (exact, else the first containing it)
#   gui.ps1 find <name> [@ <title>]     that control's rect as JSON, for the show-me overlay
#   gui.ps1 media <play|next|prev|stop|mute|up|down>   media and volume keys
#   gui.ps1 duet <call|state>              the Claude app's Duet voice call: call opens Duet and presses "Talk with Claude"
#                                          (prints called, already, or what went wrong); state prints live or idle
#   gui.ps1 watch                          until stopped, a line "click <x> <y>" for every left click, anywhere
# Without @ <title> they look in the window in front.
param([Parameter(Mandatory)][string]$Command, [Parameter(ValueFromRemainingArguments)][string[]]$Rest)

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Gui {
    delegate bool EnumProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    public struct POINT { public int X, Y; }
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);

    public static void DpiAware() { SetProcessDPIAware(); }
    public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
    // Top-level windows with a title, front to back.
    public static IntPtr[] Windows() {
        var l = new List<IntPtr>();
        EnumWindows((h, p) => { if (IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero && Title(h).Length > 0) l.Add(h); return true; }, IntPtr.Zero);
        return l.ToArray();
    }
    // Windows lets only the foreground app hand out focus, so borrow the foreground thread's input for a moment.
    public static bool Front(IntPtr h) {
        if (IsIconic(h)) ShowWindow(h, 9);
        uint pid, fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid), me = GetCurrentThreadId();
        keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); // an Alt tap unlocks SetForegroundWindow
        AttachThreadInput(me, fg, true);
        SetForegroundWindow(h); BringWindowToTop(h);
        AttachThreadInput(me, fg, false);
        return GetForegroundWindow() == h;
    }
    public static void Key(byte vk) { keybd_event(vk, 0, 1, UIntPtr.Zero); keybd_event(vk, 0, 3, UIntPtr.Zero); } // extended key, down then up
    public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
}
'@
[Gui]::DpiAware()

function Find([string]$Title) { [Gui]::Windows() | Where-Object { [Gui]::Title($_) -like "*$Title*" } | Select-Object -First 1 }
# SendKeys treats + ^ % ~ ( ) { } [ ] as commands; braces make them literal.
function Literal([string]$Text) { [regex]::Replace($Text, '[+^%~(){}\[\]]', '{$0}') -replace "`r?`n", '{ENTER}' }

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
# The window to look in: @ <title>, else the one in front.
# Inside a function a plain string would go to its caller's variable, so the message is written out first.
function Fail([string]$Message) { [Console]::Out.WriteLine($Message); exit 1 }
function Window([string]$Title) { if ($Title) { Find $Title } else { [Gui]::GetForegroundWindow() } }
# Visible controls with a name. ponytail: FindAll over every descendant takes a second or two on a big web page; a
# TreeWalker that stops at the first match is the upgrade if press gets slow.
function Controls($h) {
    $cond = New-Object System.Windows.Automation.PropertyCondition $AE::IsOffscreenProperty, $false
    $AE::FromHandle($h).FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond) |
        Where-Object { "$($_.Current.Name)".Trim() -and -not $_.Current.BoundingRectangle.IsEmpty }
}
function Kind($e) { $e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' }
function Rect($e) { $r = $e.Current.BoundingRectangle; [int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height }
# Exact name first (case ignored), then the first name that contains it; among equals, one that can be pressed.
function Match($h, [string]$Name) {
    $all = @(Controls $h)
    $hit = @($all | Where-Object { "$($_.Current.Name)".Trim() -eq $Name })
    if (-not $hit) { $hit = @($all | Where-Object { $_.Current.Name -like "*$Name*" }) }
    $press = @($hit | Where-Object { $_.GetSupportedPatterns() -contains [System.Windows.Automation.InvokePattern]::Pattern })
    if ($press) { $press[0] } else { $hit | Select-Object -First 1 }
}
function Target([string]$Text) {
    $name, $title = $Text -split '\s+@\s+|^@\s+', 2
    $h = Window $title
    if (-not $h) { Fail "No window titled like '$title'." }
    $e = Match $h $name.Trim()
    if (-not $e) { Fail "No control named like '$($name.Trim())' in $([Gui]::Title($h))." }
    $h, $e
}

# The Claude desktop app's window: the first visible titled window of a process named claude.
function ClaudeApp {
    foreach ($h in [Gui]::Windows()) {
        $id = 0; [Gui]::GetWindowThreadProcessId($h, [ref]$id) | Out-Null
        if ((Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName -eq 'claude') { return $h }
    }
}
# One control by its exact name (FindFirst stops at the first hit, so it is quick on the big Electron page).
function ByName($h, [string]$Name) {
    $AE::FromHandle($h).FindFirst([System.Windows.Automation.TreeScope]::Descendants,
        (New-Object System.Windows.Automation.PropertyCondition $AE::NameProperty, $Name))
}
function Push($h, $e) {
    $p = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return }
    [Gui]::Front($h) | Out-Null
    $x, $y, $w, $ht = Rect $e; [Gui]::Click($x + [int]($w / 2), $y + [int]($ht / 2))
}
function Wait-For($h, [string]$Name, [int]$Seconds) {
    for ($t = 0; $t -lt $Seconds * 4; $t++) { $e = ByName $h $Name; if ($e) { return $e }; Start-Sleep -Milliseconds 250 }
}

$text = $Rest -join ' '
switch ($Command) {
    'shot' {
        $file = if ($text) { $text } else { Join-Path $PSScriptRoot 'tmp\screen.png' }
        $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
        [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
        New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
        $bmp.Save($file)
        "$file ($($b.Width)x$($b.Height); click takes these pixel coordinates)"
    }
    'windows' {
        foreach ($h in [Gui]::Windows()) {
            $id = 0; [Gui]::GetWindowThreadProcessId($h, [ref]$id) | Out-Null
            "$h  $((Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName)  $([Gui]::Title($h))"
        }
    }
    'open' {
        $before = [Gui]::Windows()
        # A bare name like notepad goes to its .exe: Git Bash puts an extensionless notepad script first on
        # PATH, which Windows would offer to open with some app instead.
        $app = $Rest[0]
        if ($app -notmatch '[\\/:.]') {
            $exe = Get-Command "$app.exe" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($exe) { $app = $exe.Source }
        }
        if ($Rest.Count -gt 1) { Start-Process $app -ArgumentList $Rest[1..($Rest.Count - 1)] } else { Start-Process $app }
        $new = $null
        for ($t = 0; $t -lt 50 -and -not $new; $t++) {
            Start-Sleep -Milliseconds 200
            $new = [Gui]::Windows() | Where-Object { $_ -notin $before } | Select-Object -First 1
        }
        # Some apps (Notepad on Windows 11) reuse a window that is already open instead of making a new one.
        if (-not $new) { $new = Find $Rest[0] }
        if (-not $new) { "Started $($Rest[0]), but no window showed up."; exit 1 }
        if (-not [Gui]::Front($new)) { "Started, but could not bring $([Gui]::Title($new)) to the front."; exit 1 }
        Start-Sleep -Milliseconds 500
        "In front: $([Gui]::Title($new))"
    }
    'focus' {
        $h = Find $text
        if (-not $h) { "No window titled like '$text'."; exit 1 }
        if (-not [Gui]::Front($h)) { "Could not bring $([Gui]::Title($h)) to the front."; exit 1 }
        Start-Sleep -Milliseconds 300
        "In front: $([Gui]::Title($h))"
    }
    'type' { [System.Windows.Forms.SendKeys]::SendWait((Literal $text)); "Typed." }
    'keys' { [System.Windows.Forms.SendKeys]::SendWait($text); "Sent." }
    'controls' {
        $h = Window ($text -replace '^@\s*', '')
        if (-not $h) { "No window titled like '$text'."; exit 1 }
        "In $([Gui]::Title($h)):"
        Controls $h | Select-Object -First 300 | ForEach-Object { "$(Kind $_) | $($_.Current.Name.Trim()) | $((Rect $_) -join ',')" }
    }
    'press' {
        $h, $e = Target $text
        $what = "$(Kind $e) '$($e.Current.Name.Trim())'"
        $p = $null
        if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); "Pressed $what."; break }
        # No invoke (toggles, list items, some web controls): a real click on its middle, with its window in front.
        [Gui]::Front($h) | Out-Null
        $x, $y, $w, $ht = Rect $e
        [Gui]::Click($x + [int]($w / 2), $y + [int]($ht / 2)); "Clicked $what."
    }
    'find' {
        $h, $e = Target $text
        $x, $y, $w, $ht = Rect $e
        @{ name = $e.Current.Name.Trim(); type = Kind $e; window = [Gui]::Title($h); x = $x; y = $y; w = $w; h = $ht } | ConvertTo-Json -Compress
    }
    'media' {
        $vk = @{ play = 0xB3; pause = 0xB3; next = 0xB0; prev = 0xB1; previous = 0xB1; stop = 0xB2; mute = 0xAD; up = 0xAF; down = 0xAE }[$text]
        if (-not $vk) { "media takes play, next, prev, stop, mute, up or down."; exit 1 }
        # One tap of volume moves 2 of 100; up and down tap five times.
        1..$(if ($text -in 'up', 'down') { 5 } else { 1 }) | ForEach-Object { [Gui]::Key($vk) }
        "Sent $text."
    }
    'duet' {
        $h = ClaudeApp
        if (-not $h) { "The Claude app is not open."; exit 1 }
        $live = ByName $h 'Cancel conversation'  # shown only while a voice call is on
        if ($Rest[0] -eq 'state') { if ($live) { 'live' } else { 'idle' }; break }
        if ($live) { 'already'; break }
        [Gui]::Front($h) | Out-Null
        # Duet is a page of the Claude mode, and "Back to Claude" is on it only.
        if (-not (ByName $h 'Back to Claude')) {
            if (-not (ByName $h 'Claude Duet')) {
                $mode = Controls $h | Where-Object { (Kind $_) -eq 'RadioButton' -and $_.Current.Name -like 'Claude*' } | Select-Object -First 1
                if ($mode) { Push $h $mode }
            }
            $link = Wait-For $h 'Claude Duet' 4
            if ($link) { Push $h $link }
            Wait-For $h 'Back to Claude' 5 | Out-Null
        }
        $talk = ByName $h 'Talk with Claude'
        if (-not $talk -or -not (ByName $h 'Back to Claude')) {
            $seen = Controls $h | Where-Object { (Kind $_) -eq 'Button' -and $_.Current.Name -notmatch 'More|Mark as done|Remote Control' } |
                Select-Object -First 14 | ForEach-Object { $_.Current.Name.Trim().Substring(0, [Math]::Min(30, $_.Current.Name.Trim().Length)) }
            "No Duet voice button. Buttons seen: $($seen -join '; ')"; exit 1
        }
        Push $h $talk
        if (Wait-For $h 'Cancel conversation' 10) { 'called' }
        else { "Pressed Talk with Claude, but no call showed up: a sign-in or permission prompt may be open."; exit 1 }
    }
    'watch' {
        # Polled, like Nus's probe: a low-level mouse hook would need a message loop in this script.
        $down = $false
        while ($true) {
            $now = ([Gui]::GetAsyncKeyState(1) -band 0x8000) -ne 0
            if ($down -and -not $now) { $p = New-Object Gui+POINT; [Gui]::GetCursorPos([ref]$p) | Out-Null; [Console]::Out.WriteLine("click $($p.X) $($p.Y)"); [Console]::Out.Flush() }
            $down = $now
            Start-Sleep -Milliseconds 25
        }
    }
    'click' { [Gui]::Click([int]$Rest[0], [int]$Rest[1]); "Clicked $($Rest[0]),$($Rest[1])." }
    default { "Unknown command: $Command"; exit 1 }
}
