# Read the words on images with the OCR built into Windows (Windows PowerShell 5.1).
#   powershell -File scripts/windows-ocr.ps1 <folder of PNGs> <out.json>
# Writes {"p001.png": ["line", ...], ...}. Used by scripts/find-magazine-songs.py.
# With -Words, each word and its place in pixels instead: [{text, x, y, w, h}]. Used by tab_text.py.
param([string]$Folder, [string]$Out, [switch]$Words)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-Op($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait()
  $task.Result
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$result = [ordered]@{}
foreach ($f in Get-ChildItem -LiteralPath $Folder -Filter *.png | Sort-Object Name) {
  $file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
  $stream = Wait-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Wait-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $ocr = Wait-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  if ($Words) {
    $result[$f.Name] = @($ocr.Lines | ForEach-Object { $_.Words } | ForEach-Object {
      $b = $_.BoundingRect
      @{ text = $_.Text; x = $b.X; y = $b.Y; w = $b.Width; h = $b.Height }
    })
  } else { $result[$f.Name] = @($ocr.Lines | ForEach-Object { $_.Text }) }
  $stream.Dispose()
}
[System.IO.File]::WriteAllText($Out, ($result | ConvertTo-Json -Depth 4))
