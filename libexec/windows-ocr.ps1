param(
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [string]$Language = ''
)

# Windows OCR for computer-use-mcp (8.0): reads one image with Windows.Media.Ocr, the recognizer built into Windows 10
# and 11, and writes the macOS helper's OCR shape to stdout as UTF-8 JSON:
#
#   {"width":W,"height":H,"ocrMs":N,"language":"en-US","lines":[{"text":"..","confidence":1,"box":{"x":..,"y":..,"w":..,"h":..}}]}
#
# Boxes are image pixels from the top-left; a line's box is the union of its words' boxes. Windows.Media.Ocr gives no
# confidence, so every line says 1. A failure writes {"error":"ocr_unavailable|image_unreadable","message":".."} and
# exits 2.
#
# -Language takes a BCP-47 tag, or several separated by commas: the first one with a recognizer installed is used.
# Without it, the first of the user's profile languages that has one.
#
# 8.0: this needs Windows PowerShell 5.1 (powershell.exe). PowerShell 7 runs on .NET without the WinRT projection, so
# the `ContentType = WindowsRuntime` types below do not load there.

$ErrorActionPreference = 'Stop'

# 8.0: the JSON goes out as UTF-8 bytes written straight to stdout, so neither the console code page nor
# [Console]::OutputEncoding can turn recognised accents or CJK text into "?" on its way to the server. This file stays
# ASCII: Windows PowerShell 5.1 reads a script without a byte order mark in the ANSI code page.
function Write-Json($value) {
  $json = ConvertTo-Json -InputObject $value -Compress -Depth 6
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $stdout = [Console]::OpenStandardOutput()
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Stop-WithError([string]$code, [string]$message) {
  Write-Json ([ordered]@{ error = $code; message = $message })
  exit 2
}

# The innermost exception's message: a failed WinRT call arrives wrapped in a MethodInvocationException and an
# AggregateException, and only the last one says what went wrong.
function Get-Reason($record) {
  $exception = $record.Exception
  while ($exception.InnerException) { $exception = $exception.InnerException }
  ($exception.Message -replace '\s+', ' ').Trim()
}

# Which error a failure in the current step is reported as.
$stage = 'ocr_unavailable'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapInterpolationMode, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.ExifOrientationMode, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.ColorManagementMode, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  # WinRT's IAsyncOperation<T> has no await in Windows PowerShell; AsTask turns it into a .NET Task to wait on.
  $asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  if (-not $asTaskGeneric) { throw 'System.WindowsRuntimeSystemExtensions.AsTask was not found' }
} catch {
  Stop-WithError 'ocr_unavailable' ("Windows.Media.Ocr could not be loaded (it needs Windows 10 or 11 and Windows " +
    "PowerShell 5.1): $(Get-Reason $_)")
}

function Wait-Operation($operation, [Type]$resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $null = $task.Wait(-1)
  $task.Result
}

try {
  # -- The recognizer --
  $engine = $null
  $installed = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
  $installedText = if ($installed.Count) { $installed -join ', ' } else { 'none' }
  if ($Language) {
    foreach ($tag in $Language.Split(',')) {
      $tag = $tag.Trim()
      if (-not $tag) { continue }
      try { $candidate = [Windows.Globalization.Language]::new($tag) } catch { continue }
      if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($candidate)) { continue }
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($candidate)
      if ($engine) { break }
    }
    if (-not $engine) {
      Stop-WithError 'ocr_unavailable' ("No OCR recognizer is installed for $Language (installed: $installedText). " +
        'Add the language in Settings > Time & language > Language & region, with its optical character recognition feature.')
    }
  } else {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (-not $engine) {
      Stop-WithError 'ocr_unavailable' ("None of the user's languages has an OCR recognizer installed (installed: " +
        "$installedText). Add one in Settings > Time & language > Language & region, or pass a language that is installed.")
    }
  }

  # -- The image --
  $stage = 'image_unreadable'
  $fullPath = [System.IO.Path]::GetFullPath($ImagePath)
  if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
    Stop-WithError 'image_unreadable' "No image at $fullPath"
  }
  $file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
  $stream = Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $width = [int]$decoder.PixelWidth
  $height = [int]$decoder.PixelHeight

  # 8.0: OcrEngine refuses an image wider or taller than MaxImageDimension. A capture of a large window on a 4K
  # display can be, so such an image is scaled down to fit and the boxes scaled back up to the image's own pixels.
  $limit = [double][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $factor = 1.0
  if ($limit -gt 0 -and ($width -gt $limit -or $height -gt $limit)) {
    $factor = [Math]::Max($width, $height) / $limit
  }
  $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
  if ($factor -gt 1.0) {
    $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($width / $factor))
    $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($height / $factor))
    $transform.InterpolationMode = [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant
    $factor = $width / [double]$transform.ScaledWidth
  }
  # Bgra8 premultiplied is a format the recognizer always takes, whatever the PNG held.
  $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
      $transform,
      [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
      [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])

  # -- Recognition --
  $stage = 'ocr_unavailable'
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $clock.Stop()

  $lines = New-Object System.Collections.Generic.List[object]
  foreach ($line in @($result.Lines)) {
    $words = @($line.Words)
    if ($words.Count -eq 0) { continue }
    $left = [double]::MaxValue; $top = [double]::MaxValue
    $right = [double]::MinValue; $bottom = [double]::MinValue
    foreach ($word in $words) {
      $rect = $word.BoundingRect
      if ($rect.X -lt $left) { $left = $rect.X }
      if ($rect.Y -lt $top) { $top = $rect.Y }
      if ($rect.X + $rect.Width -gt $right) { $right = $rect.X + $rect.Width }
      if ($rect.Y + $rect.Height -gt $bottom) { $bottom = $rect.Y + $rect.Height }
    }
    $lines.Add([ordered]@{
      text = [string]$line.Text
      confidence = 1
      box = [ordered]@{
        x = [Math]::Round($left * $factor, 1)
        y = [Math]::Round($top * $factor, 1)
        w = [Math]::Round(($right - $left) * $factor, 1)
        h = [Math]::Round(($bottom - $top) * $factor, 1)
      }
    })
  }

  Write-Json ([ordered]@{
    width = $width
    height = $height
    ocrMs = [int]$clock.ElapsedMilliseconds
    language = [string]$engine.RecognizerLanguage.LanguageTag
    lines = $lines.ToArray()
  })
  exit 0
} catch {
  Stop-WithError $stage (Get-Reason $_)
}
