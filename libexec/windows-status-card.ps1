param([Parameter(Mandatory = $true)][string]$Directory)

# The Windows desktop status card for computer-use-mcp (7.6.1). Lineage: PR #40 by ShakeCrane (an opt-in WPF card with
# the same two files), with three changes from its review: the card watches the server's pid and closes when it is gone,
# it is excluded from screen capture (WDA_EXCLUDEFROMCAPTURE) so the agent never sees its own controls, and it shows
# the tool, app and window the server resolved rather than a bucketed verb.
#
# Protocol: $Directory holds state.json (written by the server) and control.txt (written here: running | paused | stopped).
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$controlFile = Join-Path $Directory 'control.txt'
$stateFile = Join-Path $Directory 'state.json'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ComputerUseCardNative {
  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
}
'@

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Width="344" Height="168" SizeToContent="Manual"
        WindowStyle="None" ResizeMode="NoResize"
        AllowsTransparency="True" Background="Transparent"
        ShowInTaskbar="False" ShowActivated="False" Topmost="True"
        WindowStartupLocation="Manual" FontFamily="Segoe UI">
 <Border x:Name="Outer" Margin="10" CornerRadius="14" Background="#F7FAFBFE" BorderBrush="#E3E6EC" BorderThickness="1">
  <Border.Effect><DropShadowEffect BlurRadius="16" ShadowDepth="2" Opacity="0.18" Color="#313747"/></Border.Effect>
  <Grid Margin="16,12,16,12">
   <Grid.RowDefinitions>
    <RowDefinition Height="22"/><RowDefinition Height="20"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/><RowDefinition Height="30"/>
   </Grid.RowDefinitions>
   <StackPanel Orientation="Horizontal" Grid.Row="0" x:Name="Header" Cursor="SizeAll">
    <Ellipse x:Name="Dot" Width="9" Height="9" Fill="#3B82F6" Margin="0,0,8,0" VerticalAlignment="Center"/>
    <TextBlock x:Name="Title" FontSize="13" FontWeight="SemiBold" Foreground="#1F2430" VerticalAlignment="Center" Text="Agent is using this PC"/>
   </StackPanel>
   <TextBlock x:Name="Action" Grid.Row="1" FontSize="12" Foreground="#5B6472" TextTrimming="CharacterEllipsis" Text="Idle"/>
   <StackPanel Grid.Row="2" x:Name="Question" Margin="0,4,0,0" Visibility="Collapsed"/>
   <StackPanel Grid.Row="2" x:Name="Recents" Margin="0,2,0,0">
    <TextBlock x:Name="Recent0" FontSize="11" Foreground="#8A919E" TextTrimming="CharacterEllipsis"/>
    <TextBlock x:Name="Recent1" FontSize="11" Foreground="#8A919E" TextTrimming="CharacterEllipsis"/>
    <TextBlock x:Name="Recent2" FontSize="11" Foreground="#8A919E" TextTrimming="CharacterEllipsis"/>
   </StackPanel>
   <StackPanel Grid.Row="3" x:Name="Machine" Orientation="Horizontal" HorizontalAlignment="Left" Margin="0,4,0,6" Visibility="Collapsed"/>
   <StackPanel Grid.Row="4" Orientation="Horizontal" HorizontalAlignment="Right" VerticalAlignment="Bottom">
    <Button x:Name="Pause" Content="Pause" Width="70" Height="26" FontSize="12" Margin="0,0,8,0" Cursor="Hand"/>
    <Button x:Name="Stop" Content="Stop" Width="62" Height="26" FontSize="12" Foreground="#AD3B3B" Cursor="Hand"/>
   </StackPanel>
  </Grid>
 </Border>
</Window>
'@
$reader = New-Object System.Xml.XmlNodeReader($xaml)
$window = [Windows.Markup.XamlReader]::Load($reader)
$header = $window.FindName('Header'); $dot = $window.FindName('Dot'); $title = $window.FindName('Title')
$action = $window.FindName('Action'); $pause = $window.FindName('Pause'); $stop = $window.FindName('Stop')
$recent = @('Recent0', 'Recent1', 'Recent2') | ForEach-Object { $window.FindName($_) }
$questionPanel = $window.FindName('Question'); $recentsPanel = $window.FindName('Recents')
$machinePanel = $window.FindName('Machine'); $script:shownMachine = ''

# 8.0: what about the machine needs attention, as calm grey chips on a strip above the buttons (there only while one
# stands): only the icon (Segoe MDL2 Assets, or a battery drawn to its charge) carries the alert's colour, orange to
# warn and red when critical; a grey meter says how full; the label is the card's secondary text; the whole line is the
# tooltip.
function Base-Height { if ($machinePanel.Visibility -eq 'Visible') { 198 } else { 168 } }
function New-Bar($width, $height, $color, $radius) {
  $b = New-Object Windows.Controls.Border; $b.Width = $width; $b.Height = $height; $b.Background = $color
  $b.CornerRadius = New-Object Windows.CornerRadius($radius); $b.HorizontalAlignment = 'Left'; $b.VerticalAlignment = 'Center'; $b
}
function New-Chip($alert, [string]$text, [string]$tip) {
  $color = if ($null -eq $alert) { '#8A919E' } elseif ($alert.level -eq 'critical') { '#C93C3C' } else { '#C9801E' }
  $chip = New-Object Windows.Controls.Border; $chip.Height = 20; $chip.CornerRadius = New-Object Windows.CornerRadius(10)
  $chip.Background = '#121F2430'; $chip.Padding = '7,0,9,0'; $chip.Margin = '0,0,6,0'; $chip.ToolTip = $tip
  $row = New-Object Windows.Controls.StackPanel; $row.Orientation = 'Horizontal'; $row.VerticalAlignment = 'Center'
  if ($null -ne $alert -and [string]$alert.kind -eq 'battery') {
    $level = [Math]::Min(1, [Math]::Max(0, [double]$alert.meter))
    $case = New-Object Windows.Controls.Border; $case.Width = 19; $case.Height = 10; $case.BorderThickness = 1
    $case.BorderBrush = '#731F2430'; $case.CornerRadius = New-Object Windows.CornerRadius(2.5); $case.VerticalAlignment = 'Center'
    $charge = New-Bar ([Math]::Max(2, 15 * $level)) 6 $color 1; $charge.Margin = '1,0,0,0'; $case.Child = $charge
    $nub = New-Bar 1.5 4 '#731F2430' 0.75; $nub.Margin = '0,0,5,0'
    [void]$row.Children.Add($case); [void]$row.Children.Add($nub)
  } elseif ($null -ne $alert) {
    $glyph = switch ([string]$alert.kind) { 'disk' { [char]0xEDA2 } 'network' { [char]0xE701 } default { [char]0xE7BA } }
    $icon = New-Object Windows.Controls.TextBlock; $icon.Text = [string]$glyph; $icon.FontFamily = 'Segoe MDL2 Assets'; $icon.FontSize = 11
    $icon.Foreground = $color; $icon.VerticalAlignment = 'Center'; $icon.Margin = '0,0,5,0'
    [void]$row.Children.Add($icon)
    if ($null -ne $alert.meter) {
      $track = New-Object Windows.Controls.Grid; $track.Width = 22; $track.Height = 5; $track.Margin = '0,0,6,0'; $track.VerticalAlignment = 'Center'
      [void]$track.Children.Add((New-Bar 22 5 '#1F1F2430' 2.5))
      [void]$track.Children.Add((New-Bar ([Math]::Max(5, 22 * [Math]::Min(1, [Math]::Max(0, [double]$alert.meter)))) 5 '#731F2430' 2.5))
      [void]$row.Children.Add($track)
    }
  }
  $label = New-Object Windows.Controls.TextBlock; $label.Text = $text; $label.FontSize = 11; $label.FontWeight = 'SemiBold'
  $label.Foreground = $(if ($null -eq $alert) { '#8A919E' } else { '#5B6472' }); $label.VerticalAlignment = 'Center'
  [void]$row.Children.Add($label)
  $chip.Child = $row
  $chip.Measure((New-Object Windows.Size([double]::PositiveInfinity, [double]::PositiveInfinity)))
  $chip
}
function Show-Machine($alerts) {
  $list = @(@($alerts) | Where-Object { $null -ne $_ })
  $key = if ($list.Count) { ($list | ConvertTo-Json -Compress -Depth 3) } else { '' }
  if ($key -eq $script:shownMachine) { return }
  # While a question shows the strip does not come or go (its fields would move under the person's pointer).
  $had = $machinePanel.Visibility -eq 'Visible'
  if ($null -ne $script:questionId -and $had -ne ($list.Count -gt 0)) { return }
  $script:shownMachine = $key
  $machinePanel.Children.Clear()
  $room = 292; $used = 0
  for ($i = 0; $i -lt $list.Count; $i++) {
    $chip = New-Chip $list[$i] ([string]$list[$i].short) ([string]$list[$i].text)
    $reserve = if ($i -lt $list.Count - 1) { 40 } else { 0 }
    if ($used + $chip.DesiredSize.Width + 6 + $reserve -gt $room) {
      $rest = @($list[$i..($list.Count - 1)])
      [void]$machinePanel.Children.Add((New-Chip $null ('+' + $rest.Count) (($rest | ForEach-Object { [string]$_.text }) -join "`n")))
      break
    }
    [void]$machinePanel.Children.Add($chip); $used += $chip.DesiredSize.Width + 6
  }
  $machinePanel.Visibility = $(if ($list.Count) { 'Visible' } else { 'Collapsed' })
  if ($null -eq $script:questionId) { $window.Height = Base-Height; Publish-Geometry }
}

$area = [System.Windows.SystemParameters]::WorkArea
$window.Left = $area.Right - $window.Width - 12
$window.Top = $area.Top + 12
$header.Add_MouseLeftButtonDown({ try { $window.DragMove() } catch {} })
$window.Add_SourceInitialized({
  # Excluded from screen capture (Windows 10 2004+), so screenshots never contain the card.
  $handle = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
  [ComputerUseCardNative]::SetWindowDisplayAffinity($handle, 0x11) | Out-Null
})
# 7.7.1: tell the server the card is on screen (until now it counted a PowerShell that exited at once as launched).
$window.Add_ContentRendered({
  try {
    $handle = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    $ready = '{"hwnd":' + [int64]$handle + ',"rect":[' + [int]$window.Left + ',' + [int]$window.Top + ',' + [int]$window.Width + ',' + [int]$window.Height + ']}'
    [System.IO.File]::WriteAllText((Join-Path $Directory 'windows-card.json'), $ready)
  } catch {}
  Publish-Geometry
})

# 8.0: the card is excluded from capture, so the agent aims at whatever it sees beneath it. The card says where it
# is (card.json, screen pixels) and moves to a clear corner when the server asks (dodge.json), before input lands there.
function Write-Atomic([string]$path, [string]$text) {
  $tmp = "$path.$PID.tmp"
  try {
    [System.IO.File]::WriteAllText($tmp, $text)
    if (Test-Path $path) { [System.IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [System.IO.File]::Move($tmp, $path) }
  } catch { try { [System.IO.File]::WriteAllText($path, $text) } catch {} }
}
function Publish-Geometry {
  try {
    $handle = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    $r = New-Object 'ComputerUseCardNative+RECT'
    if ([ComputerUseCardNative]::GetWindowRect($handle, [ref]$r)) {
      $json = '{"frame":{"x":' + $r.Left + ',"y":' + $r.Top + ',"width":' + ($r.Right - $r.Left) + ',"height":' + ($r.Bottom - $r.Top) + '},"pid":' + $PID + '}'
      Write-Atomic (Join-Path $Directory 'card.json') $json
    }
  } catch {}
}
$script:dodgeSeq = -1
function Test-Clear($left, $top, $points) {
  foreach ($p in $points) {
    if ($p.X -ge ($left - 8) -and $p.X -lt ($left + $window.Width + 8) -and $p.Y -ge ($top - 8) -and $p.Y -lt ($top + $window.Height + 8)) { return $false }
  }
  return $true
}
function Invoke-Dodge {
  $file = Join-Path $Directory 'dodge.json'
  if (-not (Test-Path $file)) { return }
  try { $request = [System.IO.File]::ReadAllText($file) | ConvertFrom-Json } catch { return }
  if ($null -eq $request -or $null -eq $request.seq -or [int]$request.seq -eq $script:dodgeSeq) { return }
  $script:dodgeSeq = [int]$request.seq
  # The server's points are screen pixels; the window is placed in device-independent units.
  $scaleX = 1.0; $scaleY = 1.0
  $source = [System.Windows.PresentationSource]::FromVisual($window)
  if ($source -and $source.CompositionTarget) { $scaleX = $source.CompositionTarget.TransformToDevice.M11; $scaleY = $source.CompositionTarget.TransformToDevice.M22 }
  $points = @($request.avoid | ForEach-Object { New-Object System.Windows.Point(([double]$_[0] / $scaleX), ([double]$_[1] / $scaleY)) })
  if (-not (Test-Clear $window.Left $window.Top $points)) {
    $area = [System.Windows.SystemParameters]::WorkArea
    $corners = @(
      @(($area.Right - $window.Width - 12), ($area.Top + 12)),
      @(($area.Right - $window.Width - 12), ($area.Bottom - $window.Height - 12)),
      @(($area.Left + 12), ($area.Bottom - $window.Height - 12)),
      @(($area.Left + 12), ($area.Top + 12))
    )
    foreach ($corner in $corners) {
      if (Test-Clear $corner[0] $corner[1] $points) { $window.Left = $corner[0]; $window.Top = $corner[1]; break }
    }
  }
  Publish-Geometry
}
$window.Add_LocationChanged({ Publish-Geometry })

function Write-Control([string]$value) {
  try {
    $tmp = "$controlFile.$PID.tmp"
    [System.IO.File]::WriteAllText($tmp, $value)
    [System.IO.File]::Move($tmp, $controlFile, $true)
  } catch { try { [System.IO.File]::WriteAllText($controlFile, $value) } catch {} }
}
function Read-Control { try { return [System.IO.File]::ReadAllText($controlFile).Trim().ToLowerInvariant() } catch { return 'running' } }

$script:frame = $null
$pause.Add_Click({
  $mode = Read-Control
  if ($mode -eq 'stopped') { return }
  Write-Control $(if ($mode -eq 'paused') { 'running' } else { 'paused' })
})
# 7.7.0: once stopped, the button reads Close and dismisses the card; the server keeps the stopped state.
$stop.Add_Click({ if ((Read-Control) -eq 'stopped') { $window.Close() } else { Write-Control 'stopped' } })

function Describe($item) {
  $text = [string]$item.label
  if ($item.app) {
    $name = [string]$item.app
    try { $proc = Get-Process -Name ([System.IO.Path]::GetFileNameWithoutExtension($name)) -ErrorAction SilentlyContinue | Select-Object -First 1; if ($proc -and $proc.MainWindowTitle) { } } catch {}
    $text += " in $name"
    if ($item.window) { $text += " · " + [string]$item.window }
  }
  return $text
}

# 8.0: a question for the person (genui-shaped: title, rows, fields, buttons). The answer goes to answer.json, so the
# person replies here instead of switching to the chat app; the server takes it and the card goes back to its lines.
$script:questionId = $null; $script:fieldControls = @()
function Add-QuestionText([string]$text, [double]$size, [string]$weight, [string]$color) {
  $t = New-Object Windows.Controls.TextBlock; $t.Text = $text; $t.FontSize = $size; $t.TextWrapping = 'Wrap'; $t.Margin = '0,2,0,2'; $t.Foreground = $color
  if ($weight) { $t.FontWeight = $weight }
  [void]$questionPanel.Children.Add($t)
}
function Send-Answer([string]$choice) {
  $values = @{}
  foreach ($pair in $script:fieldControls) {
    $f = $pair[0]; $c = $pair[1]
    if ($c -is [Windows.Controls.CheckBox]) { $values[[string]$f.name] = [bool]$c.IsChecked }
    elseif ($c -is [Windows.Controls.ComboBox]) { $values[[string]$f.name] = [string]$c.SelectedItem }
    else { $values[[string]$f.name] = [string]$c.Text }
  }
  $json = @{ id = $script:questionId; action = $choice; values = $values } | ConvertTo-Json -Compress -Depth 4
  Write-Atomic (Join-Path $Directory 'answer.json') $json
  foreach ($child in $questionPanel.Children) { if ($child -is [Windows.Controls.StackPanel]) { foreach ($b in $child.Children) { $b.IsEnabled = $false } } }
}
function Show-Question($q) {
  $id = if ($null -ne $q) { [string]$q.id } else { $null }
  if ($id -eq $script:questionId) { return }
  $script:questionId = $id; $questionPanel.Children.Clear(); $script:fieldControls = @()
  if ($null -eq $q) {
    $questionPanel.Visibility = 'Collapsed'; $recentsPanel.Visibility = 'Visible'
    $window.SizeToContent = 'Manual'; $window.Height = Base-Height; Publish-Geometry; return
  }
  $recentsPanel.Visibility = 'Collapsed'; $questionPanel.Visibility = 'Visible'
  Add-QuestionText ($(if ($q.finish) { 'The agent is done' } else { 'The agent asks' })) 11 $null '#5B6472'
  Add-QuestionText ([string]$q.title) 13 'SemiBold' '#1F2430'
  if ($q.detail) { Add-QuestionText ([string]$q.detail) 12 $null '#5B6472' }
  foreach ($row in @($q.rows)) { if ($row) { Add-QuestionText ("$($row.label): $($row.value)") 11 $null '#1F2430' } }
  foreach ($field in @($q.fields)) {
    if (-not $field) { continue }
    switch ([string]$field.type) {
      'checkbox' {
        $c = New-Object Windows.Controls.CheckBox; $c.Content = [string]$field.label; $c.Margin = '0,4,0,2'
        $c.IsChecked = ([string]$field.value -eq 'True' -or [string]$field.value -eq 'true')
        [void]$questionPanel.Children.Add($c); $script:fieldControls += , @($field, $c)
      }
      'choice' {
        Add-QuestionText ([string]$field.label) 11 $null '#5B6472'
        $c = New-Object Windows.Controls.ComboBox; foreach ($o in @($field.options)) { [void]$c.Items.Add([string]$o) }
        if ($field.value) { $c.SelectedItem = [string]$field.value } else { $c.SelectedIndex = 0 }
        [void]$questionPanel.Children.Add($c); $script:fieldControls += , @($field, $c)
      }
      default {
        Add-QuestionText ([string]$field.label) 11 $null '#5B6472'
        $c = New-Object Windows.Controls.TextBox; $c.Text = [string]$field.value
        if ([string]$field.type -eq 'longText') { $c.AcceptsReturn = $true; $c.TextWrapping = 'Wrap'; $c.Height = 48 }
        [void]$questionPanel.Children.Add($c); $script:fieldControls += , @($field, $c)
      }
    }
  }
  $buttons = New-Object Windows.Controls.StackPanel; $buttons.Orientation = 'Horizontal'; $buttons.HorizontalAlignment = 'Right'; $buttons.Margin = '0,8,0,4'
  $first = $true
  foreach ($choice in @($q.actions)) {
    $b = New-Object Windows.Controls.Button; $b.Content = [string]$choice.label; $b.MinWidth = 70; $b.Height = 26; $b.Margin = '8,0,0,0'; $b.Tag = [string]$choice.id
    if ($first) { $b.IsDefault = $true; $first = $false }
    $b.Add_Click({ param($source, $e) Send-Answer ([string]$source.Tag) })
    [void]$buttons.Children.Add($b)
  }
  [void]$questionPanel.Children.Add($buttons)
  # Grow to fit, keep the height explicit (the dodge code reads it), and stay on the work area.
  $window.SizeToContent = 'Height'; $window.UpdateLayout()
  $height = $window.ActualHeight; $window.SizeToContent = 'Manual'; $window.Height = $height
  $area = [System.Windows.SystemParameters]::WorkArea
  if ($window.Top + $height -gt $area.Bottom - 12) { $window.Top = [Math]::Max($area.Top + 12, $area.Bottom - 12 - $height) }
  # Clicking into a text field activates the card (it is shown without activation, not barred from it).
  Publish-Geometry
}

$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(200)
$timer.Add_Tick({
  if (-not (Test-Path $controlFile)) { $window.Close(); return }
  if (Test-Path $stateFile) {
    try { $script:frame = [System.IO.File]::ReadAllText($stateFile) | ConvertFrom-Json } catch {}
  }
  if ($null -ne $script:frame -and $script:frame.pid) {
    # The server is gone: leave nothing on screen.
    if (-not (Get-Process -Id ([int]$script:frame.pid) -ErrorAction SilentlyContinue)) { $window.Close(); return }
  }
  $mode = Read-Control
  $state = if ($null -ne $script:frame) { [string]$script:frame.state } else { 'running' }
  if ($mode -eq 'stopped') { $state = 'stopped' } elseif ($mode -eq 'paused') { $state = 'paused' }
  $elapsed = '0:00'
  if ($null -ne $script:frame) {
    $seconds = [int][Math]::Max(0, ((Get-Date) - [DateTimeOffset]::FromUnixTimeMilliseconds([long]$script:frame.startedAt).LocalDateTime).TotalSeconds)
    $elapsed = if ($seconds -ge 3600) { '{0}:{1:00}:{2:00}' -f [int]($seconds / 3600), [int](($seconds % 3600) / 60), ($seconds % 60) } else { '{0}:{1:00}' -f [int]($seconds / 60), ($seconds % 60) }
  }
  $current = if ($null -ne $script:frame -and $script:frame.action) { Describe $script:frame.action } else { 'Idle' }
  # The strip first: a question that arrives with it is laid out around it.
  Show-Machine $(if ($null -ne $script:frame) { $script:frame.machine } else { $null })
  Show-Question $(if ($null -ne $script:frame) { $script:frame.question } else { $null })
  if ($state -eq 'stopped' -and $null -ne $script:frame -and [string]$script:frame.reason -eq 'finished') { $state = 'finished' }
  switch ($state) {
    'finished' { $dot.Fill = '#2E9E5B'; $title.Text = "Agent finished · $elapsed"; $action.Text = 'The work is done and the session has ended. Close this card.'; $pause.IsEnabled = $false; $stop.Content = 'Close'; $stop.IsEnabled = $true }
    'stopped' { $dot.Fill = '#D64545'; $title.Text = "Agent stopped · $elapsed"; $action.Text = 'No further desktop input this session. Restart the server to resume.'; $pause.IsEnabled = $false; $stop.Content = 'Close'; $stop.IsEnabled = $true }
    'paused'  {
      $dot.Fill = '#E8A33D'; $pause.Content = 'Resume'; $pause.IsEnabled = $true; $stop.IsEnabled = $true
      if ($null -ne $script:frame -and $script:frame.handoff) {
        $title.Text = "Your turn · $elapsed"; $action.Text = [string]$script:frame.handoff.message + ' Press Resume when you are done.'
      } elseif ($null -ne $script:frame -and [string]$script:frame.reason -eq 'takeover') {
        $title.Text = "You took over · $elapsed"; $action.Text = 'The agent waits while you use the mouse or keyboard, and resumes when you stop.'
      } elseif ($null -ne $script:frame -and $script:frame.watching) {
        $title.Text = "Agent paused · $elapsed"; $action.Text = 'The watch sees nothing and nothing is changed until you resume.'
      } else {
        $title.Text = "Agent paused · $elapsed"; $action.Text = 'Mutations are refused; it can still look. Resume when you are ready.'
      }
    }
    default {
      $pause.Content = 'Pause'; $pause.IsEnabled = $true; $stop.IsEnabled = $true
      $waiting = if ($null -ne $script:frame) { [string]$script:frame.waiting } else { '' }
      if ($waiting -eq 'user_active') { $dot.Fill = '#E8A33D'; $title.Text = "Agent waiting for you · $elapsed"; $action.Text = 'You are typing or moving the mouse; it resumes when you stop.' }
      elseif ($waiting -eq 'approval') { $dot.Fill = '#E8A33D'; $title.Text = "Agent needs approval · $elapsed"; $action.Text = $current }
      elseif ($null -ne $script:frame -and $script:frame.watching -and -not $script:frame.action) {
        # 7.8: watching without acting: say what it can see, and that Pause stops it seeing.
        $dot.Fill = '#A855F7'; $title.Text = "Agent is watching this PC · $elapsed"; $action.Text = "Sees $([string]$script:frame.watching.target). Pause and it sees nothing."
      }
      else {
        $dot.Fill = '#3B82F6'; $title.Text = $(if ($null -ne $script:frame -and [string]$script:frame.mode -eq 'background') { "Agent is working in the background · $elapsed" } else { "Agent is using this PC · $elapsed" }); $action.Text = $current
        $chord = if ($null -ne $script:frame) { [string]$script:frame.chord } else { '' }
        if ($current -eq 'Idle' -and $chord) { $action.Text = "Idle · $(($chord -split '\+' | ForEach-Object { $_.Substring(0,1).ToUpper() + $_.Substring(1) }) -join '+') stops it from any app" }
      }
    }
  }
  $chordText = if ($null -ne $script:frame) { [string]$script:frame.chord } else { '' }
  $stop.ToolTip = if ($chordText) { "Stop the agent for this session (or press $chordText anywhere)" } else { 'Stop the agent for this session' }
  $items = @()
  if ($null -ne $script:frame -and $script:frame.recent) { $items = @($script:frame.recent) }
  for ($i = 0; $i -lt $recent.Count; $i++) {
    if ($i -lt $items.Count) {
      $mark = if ($items[$i].outcome -eq 'failed') { 'x' } else { 'ok' }
      $recent[$i].Text = "$mark  " + (Describe $items[$i])
      $recent[$i].Foreground = if ($items[$i].outcome -eq 'failed') { '#B14C4C' } else { '#8A919E' }
    } else { $recent[$i].Text = '' }
  }
})
$timer.Start()
# 8.0: a quick look for a move request, so a click under the card waits tens of milliseconds, not a whole tick.
$dodgeTimer = New-Object Windows.Threading.DispatcherTimer
$dodgeTimer.Interval = [TimeSpan]::FromMilliseconds(40)
$dodgeTimer.Add_Tick({ Invoke-Dodge })
$dodgeTimer.Start()
try { $null = $window.ShowDialog() } finally { $timer.Stop(); $dodgeTimer.Stop() }
