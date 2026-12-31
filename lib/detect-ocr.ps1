$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null

$engines = @{}
foreach ($tag in 'en-US', 'ja-JP') {
    $language = [Windows.Globalization.Language]::new($tag)
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
    if ($null -ne $engine) {
        $engines[$tag] = $engine
    }
}

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
    $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters().Length -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

$writeTask = $asTask.MakeGenericMethod([uint32])
$decoderTask = $asTask.MakeGenericMethod([Windows.Graphics.Imaging.BitmapDecoder])
$bitmapTask = $asTask.MakeGenericMethod([Windows.Graphics.Imaging.SoftwareBitmap])
$recognizeTask = $asTask.MakeGenericMethod([Windows.Media.Ocr.OcrResult])

function Wait-WinRtResult($operation, [Reflection.MethodInfo]$method) {
    $task = $method.Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
}

function Read-PngText([byte[]]$bytes, $engine) {
    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $bitmap = $null
    try {
        $writer = [Windows.Storage.Streams.DataWriter]::new($stream)
        try {
            $writer.WriteBytes($bytes)
            [void](Wait-WinRtResult ($writer.StoreAsync()) $writeTask)
            [void]$writer.DetachStream()
        } finally {
            $writer.Dispose()
        }

        $stream.Seek(0)
        $decoder = Wait-WinRtResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync(
            [Windows.Graphics.Imaging.BitmapDecoder]::PngDecoderId, $stream)) $decoderTask
        $limit = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
        if ($decoder.PixelWidth -gt $limit -or $decoder.PixelHeight -gt $limit) {
            throw 'The PNG dimensions exceed the OCR limit.'
        }
        $bitmap = Wait-WinRtResult ($decoder.GetSoftwareBitmapAsync()) $bitmapTask
        $result = Wait-WinRtResult ($engine.RecognizeAsync($bitmap)) $recognizeTask
        return [string]$result.Text
    } finally {
        if ($null -ne $bitmap) {
            $bitmap.Dispose()
        }
        $stream.Dispose()
    }
}

while ($null -ne ($line = [Console]::ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) {
        continue
    }
    $id = $null
    try {
        $request = ConvertFrom-Json -InputObject $line
        $id = $request.id
        if ($request.image -isnot [string] -or $request.image.Length -eq 0 -or $request.image.Length -gt 1000000) {
            throw 'Expected a Base64 PNG image of at most 1000000 characters.'
        }
        $tag = 'en-US'
        if ($request.language) {
            $tag = [string]$request.language
        }
        if (-not $engines.ContainsKey($tag)) {
            throw "Windows OCR language is unavailable: $tag"
        }
        $bytes = [Convert]::FromBase64String($request.image)
        $response = @{ id = $id; text = (Read-PngText $bytes $engines[$tag]) }
    } catch {
        $response = @{ id = $id; error = $_.Exception.GetBaseException().Message }
    }
    [Console]::WriteLine((ConvertTo-Json -InputObject $response -Compress -Depth 3))
}
