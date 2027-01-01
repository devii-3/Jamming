# Jamming Desktop - Windows SMTC Media Watcher (Strict Windows PowerShell 5.1 Compatible)
# No PowerShell 7 operators (no ??, ?., or ternary ?:) are used anywhere in this script.

$ErrorActionPreference = "Stop"

try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus, Windows.Media.Control, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime]

# Resolve both generic AsTask<T>(IAsyncOperation<T>) and non-generic AsTask(IAsyncAction) reflection overloads
$script:AsTaskGenericMethod = $null
$script:AsTaskActionMethod = $null

$extMethods = [System.WindowsRuntimeSystemExtensions].GetMethods()
foreach ($m in $extMethods) {
    if ($m.Name -ne "AsTask") { continue }
    $params = $m.GetParameters()
    if ($params.Count -ne 1) { continue }
    $paramName = $params[0].ParameterType.Name
    if ($m.IsGenericMethodDefinition -and $paramName -eq 'IAsyncOperation`1') {
        $script:AsTaskGenericMethod = $m
    } elseif ((-not $m.IsGenericMethodDefinition) -and $paramName -eq "IAsyncAction") {
        $script:AsTaskActionMethod = $m
    }
}

if ($null -eq $script:AsTaskGenericMethod) {
    [Console]::Error.WriteLine("[media-watcher] Failed to resolve WinRT AsTask<T> overload.")
    exit 1
}

function Invoke-WinRTAsync {
    param(
        [Parameter(Mandatory = $true)]$WinRTOperation,
        [Parameter(Mandatory = $true)][Type]$ResultType,
        [int]$TimeoutMs = 4000
    )
    $closedMethod = $script:AsTaskGenericMethod.MakeGenericMethod($ResultType)
    $netTask = $closedMethod.Invoke($null, @($WinRTOperation))
    if (-not $netTask.Wait($TimeoutMs)) {
        return $null
    }
    if ($netTask.IsFaulted -or $netTask.IsCanceled) {
        return $null
    }
    return $netTask.Result
}

function Invoke-WinRTAction {
    param(
        [Parameter(Mandatory = $true)]$WinRTAction,
        [int]$TimeoutMs = 4000
    )
    if ($null -eq $script:AsTaskActionMethod) {
        return $false
    }
    $netTask = $script:AsTaskActionMethod.Invoke($null, @($WinRTAction))
    if (-not $netTask.Wait($TimeoutMs)) {
        return $false
    }
    return (-not $netTask.IsFaulted -and -not $netTask.IsCanceled)
}

function Emit-JsonLine {
    param([Parameter(Mandatory = $true)][string]$Json)
    try {
        [Console]::Out.WriteLine($Json)
        [Console]::Out.Flush()
    } catch {
        # Parent closed stdout pipe
        exit 0
    }
}

function Test-IsBrowserAppId {
    param([string]$AppId)
    if ([string]::IsNullOrWhiteSpace($AppId)) { return $false }
    $lower = $AppId.ToLowerInvariant()
    if ($lower -like "*youtubemusic*" -or $lower -like "*youtube*music*" -or $lower -like "*ytmusic*") {
        return $false
    }
    if ($lower -like "*chrome*" -or $lower -like "*msedge*" -or $lower -like "*edge*" -or $lower -like "*firefox*" -or $lower -like "*brave*" -or $lower -like "*opera*" -or $lower -like "*vivaldi*" -or $lower -like "*arc*") {
        return $true
    }
    return $false
}

function Format-AppName {
    param([string]$AppId)
    if ([string]::IsNullOrWhiteSpace($AppId)) {
        return "System Media"
    }
    $lower = $AppId.ToLowerInvariant()
    if ($lower -like "*spotify*") { return "Spotify" }
    if ($lower -like "*applemusic*" -or $lower -like "*apple.music*" -or $lower -like "*itunes*") { return "Apple Music" }
    if ($lower -like "*vlc*") { return "VLC" }
    if ($lower -like "*wmplayer*" -or $lower -like "*zunemusic*" -or $lower -like "*mediaplayer*") { return "Media Player" }
    if ($lower -like "*youtubemusic*" -or $lower -like "*youtube*music*" -or $lower -like "*ytmusic*") { return "YouTube Music" }
    if ($lower -like "*youtube*") { return "YouTube" }
    if ($lower -like "*soundcloud*") { return "SoundCloud" }
    if ($lower -like "*brave*") { return "Brave" }
    if ($lower -like "*chrome*") { return "Chrome" }
    if ($lower -like "*msedge*" -or $lower -like "*edge*") { return "Edge" }
    if ($lower -like "*firefox*") { return "Firefox" }
    if ($lower -like "*opera*") { return "Opera" }
    if ($lower -like "*tidal*") { return "Tidal" }
    if ($lower -like "*amazon*music*") { return "Amazon Music" }
    if ($lower -like "*deezer*") { return "Deezer" }

    $cleaned = $AppId
    $exclIdx = $cleaned.IndexOf("!")
    if ($exclIdx -gt 0) {
        $cleaned = $cleaned.Substring(0, $exclIdx)
    }
    $underscoreIdx = $cleaned.IndexOf("_")
    if ($underscoreIdx -gt 0) {
        $cleaned = $cleaned.Substring(0, $underscoreIdx)
    }
    $cleaned = $cleaned -replace '\.exe$', ''
    $dotIdx = $cleaned.LastIndexOf(".")
    if ($dotIdx -ge 0 -and $dotIdx -lt ($cleaned.Length - 1)) {
        $cleaned = $cleaned.Substring($dotIdx + 1)
    }
    $cleaned = $cleaned.Trim()
    if ([string]::IsNullOrWhiteSpace($cleaned)) {
        return "System Media"
    }
    return $cleaned
}

function Get-SessionTitleSafe {
    param($Session)
    if ($null -eq $Session) { return "" }
    try {
        $p = Invoke-WinRTAsync -WinRTOperation ($Session.TryGetMediaPropertiesAsync()) -ResultType ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) -TimeoutMs 1500
        if ($null -ne $p -and $null -ne $p.Title) {
            return [string]$p.Title
        }
    } catch {
    }
    return ""
}

function Get-ActiveMediaSession {
    param($Manager)
    if ($null -eq $Manager) { return $null }

    $sessions = $null
    try {
        $sessions = $Manager.GetSessions()
    } catch {
        $sessions = $null
    }

    $current = $null
    try {
        $current = $Manager.GetCurrentSession()
    } catch {
        $current = $null
    }

    # 1. Scan ALL sessions first so a paused browser never hides an actively playing desktop app
    $playingDedicated = $null
    $playingBrowser = $null
    $firstWithTitle = $null

    if ($null -ne $sessions) {
        foreach ($s in $sessions) {
            if ($null -eq $s) { continue }
            $appId = ""
            try { $appId = [string]$s.SourceAppUserModelId } catch { $appId = "" }
            $isBrowser = Test-IsBrowserAppId -AppId $appId

            $isPlaying = $false
            try {
                $pb = $s.GetPlaybackInfo()
                if ($null -ne $pb -and $pb.PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing) {
                    $isPlaying = $true
                }
            } catch {
                $isPlaying = $false
            }

            if ($isPlaying) {
                if (-not $isBrowser) {
                    if ($null -eq $playingDedicated) { $playingDedicated = $s }
                } else {
                    if ($null -eq $playingBrowser) { $playingBrowser = $s }
                }
            }

            if ($null -eq $firstWithTitle) {
                $t = Get-SessionTitleSafe -Session $s
                if (-not [string]::IsNullOrWhiteSpace($t)) {
                    $firstWithTitle = $s
                }
            }
        }
    }

    if ($null -ne $playingDedicated) { return $playingDedicated }
    if ($null -ne $playingBrowser) { return $playingBrowser }

    # 2. Otherwise fall back to GetCurrentSession() if it has a non-empty Title, or first session with a Title
    if ($null -ne $current) {
        $ct = Get-SessionTitleSafe -Session $current
        if (-not [string]::IsNullOrWhiteSpace($ct)) {
            return $current
        }
    }
    if ($null -ne $firstWithTitle) { return $firstWithTitle }
    return $current
}

function Read-ThumbnailDataUrl {
    param($ThumbnailRef)
    if ($null -eq $ThumbnailRef) { return "" }

    $stream = $null
    $reader = $null
    try {
        $stream = Invoke-WinRTAsync -WinRTOperation ($ThumbnailRef.OpenReadAsync()) -ResultType ([Windows.Storage.Streams.IRandomAccessStreamWithContentType]) -TimeoutMs 3000
        if ($null -eq $stream) { return "" }

        $size = [uint64]$stream.Size
        if ($size -eq 0 -or $size -gt 2097152) {
            return ""
        }

        $len = [uint32]$size
        $inputStream = $stream.GetInputStreamAt(0)
        $reader = New-Object Windows.Storage.Streams.DataReader($inputStream)
        $loaded = Invoke-WinRTAsync -WinRTOperation ($reader.LoadAsync($len)) -ResultType ([uint32]) -TimeoutMs 3000
        if ($null -eq $loaded -or $loaded -eq 0) {
            return ""
        }

        $bytes = New-Object byte[] ([int]$loaded)
        $reader.ReadBytes($bytes)

        $mime = ""
        try {
            $mime = [string]$stream.ContentType
        } catch {
            $mime = ""
        }
        if ([string]::IsNullOrWhiteSpace($mime) -or -not $mime.ToLowerInvariant().StartsWith("image/")) {
            $mime = "image/jpeg"
        }

        $b64 = [Convert]::ToBase64String($bytes)
        return "data:$mime;base64,$b64"
    } catch {
        return ""
    } finally {
        if ($null -ne $reader) {
            try { $reader.DetachStream() | Out-Null } catch {}
            try { $reader.Dispose() } catch {}
        }
        if ($null -ne $stream) {
            try { $stream.Dispose() } catch {}
        }
    }
}

function Invoke-MediaControlCommand {
    param(
        [string]$RawCommand,
        $Manager
    )
    if ([string]::IsNullOrWhiteSpace($RawCommand) -or $null -eq $Manager) {
        return
    }
    $cmd = $RawCommand.Trim()
    $lower = $cmd.ToLowerInvariant()

    $session = Get-ActiveMediaSession -Manager $Manager
    if ($null -eq $session) {
        return
    }

    try {
        if ($lower -eq "toggle" -or $lower -eq "playpause") {
            $null = Invoke-WinRTAsync -WinRTOperation ($session.TryTogglePlayPauseAsync()) -ResultType ([bool]) -TimeoutMs 2500
        } elseif ($lower -eq "play") {
            $null = Invoke-WinRTAsync -WinRTOperation ($session.TryPlayAsync()) -ResultType ([bool]) -TimeoutMs 2500
        } elseif ($lower -eq "pause") {
            $null = Invoke-WinRTAsync -WinRTOperation ($session.TryPauseAsync()) -ResultType ([bool]) -TimeoutMs 2500
        } elseif ($lower -eq "next") {
            $null = Invoke-WinRTAsync -WinRTOperation ($session.TrySkipNextAsync()) -ResultType ([bool]) -TimeoutMs 2500
        } elseif ($lower -eq "prev" -or $lower -eq "previous") {
            $null = Invoke-WinRTAsync -WinRTOperation ($session.TrySkipPreviousAsync()) -ResultType ([bool]) -TimeoutMs 2500
        } elseif ($lower.StartsWith("seek:")) {
            $secStr = $cmd.Substring(5).Trim()
            $secVal = 0.0
            if ([double]::TryParse($secStr, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$secVal)) {
                if ($secVal -lt 0) { $secVal = 0.0 }
                $ticks = [int64][Math]::Round($secVal * 10000000.0)
                try {
                    $tl = $session.GetTimelineProperties()
                    if ($null -ne $tl -and $null -ne $tl.StartTime) {
                        $ticks = $ticks + $tl.StartTime.Ticks
                    }
                } catch {
                }
                $null = Invoke-WinRTAsync -WinRTOperation ($session.TryChangePlaybackPositionAsync($ticks)) -ResultType ([bool]) -TimeoutMs 2500
            }
        }
    } catch {
        [Console]::Error.WriteLine("[media-watcher] Command '$cmd' failed: " + $_.Exception.Message)
    }
}

# Acquire SMTC session manager
$manager = $null
try {
    $reqOp = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()
    $manager = Invoke-WinRTAsync -WinRTOperation $reqOp -ResultType ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) -TimeoutMs 6000
} catch {
    [Console]::Error.WriteLine("[media-watcher] RequestAsync failed: " + $_.Exception.Message)
    exit 1
}

if ($null -eq $manager) {
    [Console]::Error.WriteLine("[media-watcher] Could not initialize GlobalSystemMediaTransportControlsSessionManager.")
    exit 1
}

# Startup heartbeat so Electron confirms the watcher started
Emit-JsonLine '{"__ready":true}'

# Non-blocking stdin reader (single pending ReadLineAsync checked each loop iteration)
$stdinTask = $null
try {
    $stdinTask = [Console]::In.ReadLineAsync()
} catch {
    $stdinTask = $null
}

$cachedCoverKey = ""
$cachedCoverDataUrl = ""
$lastEmittedMetaKey = ""
$lastEmittedPos = -1.0
$lastEmittedDuration = -1.0
$lastEmittedAtUtc = [DateTime]::UtcNow
$lastPollUtc = [DateTime]::MinValue
$hadActiveTrack = $false
$forcePoll = $true

while ($true) {
    # 1. Check non-blocking stdin task
    if ($null -ne $stdinTask -and $stdinTask.IsCompleted) {
        $cmdLine = $null
        $eof = $false
        if ($stdinTask.IsFaulted -or $stdinTask.IsCanceled) {
            $eof = $true
        } else {
            $cmdLine = $stdinTask.Result
            if ($null -eq $cmdLine) {
                $eof = $true
            }
        }

        if ($eof) {
            break
        }

        if (-not [string]::IsNullOrWhiteSpace($cmdLine)) {
            Invoke-MediaControlCommand -RawCommand $cmdLine -Manager $manager
            $forcePoll = $true
        }

        try {
            $stdinTask = [Console]::In.ReadLineAsync()
        } catch {
            break
        }
    }

    # 2. Poll SMTC every ~750ms (or immediately after a control command)
    $nowUtc = [DateTime]::UtcNow
    $msSincePoll = ($nowUtc - $lastPollUtc).TotalMilliseconds
    if ($forcePoll -or $msSincePoll -ge 750) {
        $forcePoll = $false
        $lastPollUtc = $nowUtc

        $session = Get-ActiveMediaSession -Manager $manager
        if ($null -eq $session) {
            if ($hadActiveTrack) {
                $hadActiveTrack = $false
                $lastEmittedMetaKey = ""
                $lastEmittedPos = -1.0
                $lastEmittedDuration = -1.0
                Emit-JsonLine "null"
            }
        } else {
            $props = $null
            try {
                $props = Invoke-WinRTAsync -WinRTOperation ($session.TryGetMediaPropertiesAsync()) -ResultType ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) -TimeoutMs 3000
            } catch {
                $props = $null
            }

            $title = ""
            $artist = ""
            $album = ""
            $thumbRef = $null
            if ($null -ne $props) {
                if ($null -ne $props.Title) { $title = [string]$props.Title }
                if ($null -ne $props.Artist) { $artist = [string]$props.Artist }
                if ($null -ne $props.AlbumTitle) { $album = [string]$props.AlbumTitle }
                $thumbRef = $props.Thumbnail
            }

            if ([string]::IsNullOrWhiteSpace($title)) {
                if ($hadActiveTrack) {
                    $hadActiveTrack = $false
                    $lastEmittedMetaKey = ""
                    $lastEmittedPos = -1.0
                    $lastEmittedDuration = -1.0
                    Emit-JsonLine "null"
                }
            } else {
                $appId = ""
                try {
                    $appId = [string]$session.SourceAppUserModelId
                } catch {
                    $appId = ""
                }
                $appName = Format-AppName -AppId $appId

                $isPlaying = $false
                try {
                    $pbInfo = $session.GetPlaybackInfo()
                    if ($null -ne $pbInfo -and $pbInfo.PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing) {
                        $isPlaying = $true
                    }
                } catch {
                    $isPlaying = $false
                }

                $position = 0.0
                $duration = 0.0
                try {
                    $tl = $session.GetTimelineProperties()
                    if ($null -ne $tl) {
                        $startSec = 0.0
                        if ($null -ne $tl.StartTime) {
                            $startSec = [double]$tl.StartTime.TotalSeconds
                        }
                        $endSec = 0.0
                        if ($null -ne $tl.EndTime) {
                            $endSec = [double]$tl.EndTime.TotalSeconds
                        }
                        if ($endSec -gt $startSec) {
                            $duration = $endSec - $startSec
                        }
                        $rawPosSec = 0.0
                        if ($null -ne $tl.Position) {
                            $rawPosSec = [double]$tl.Position.TotalSeconds - $startSec
                        }
                        if ($rawPosSec -lt 0) { $rawPosSec = 0.0 }
                        $position = $rawPosSec
                        if ($isPlaying -and $null -ne $tl.LastUpdatedTime) {
                            $updatedUtc = $tl.LastUpdatedTime.UtcDateTime
                            if ($updatedUtc.Year -gt 1970) {
                                $elapsed = ($nowUtc - $updatedUtc).TotalSeconds
                                if ($elapsed -gt 0 -and $elapsed -lt 36000) {
                                    $position = $position + $elapsed
                                }
                            }
                        }
                        if ($duration -gt 0 -and $position -gt $duration) {
                            $position = $duration
                        }
                    }
                } catch {
                }

                $coverKey = "$appName|$title|$artist|$album"
                if ($coverKey -ne $cachedCoverKey) {
                    $cachedCoverKey = $coverKey
                    try {
                        $cachedCoverDataUrl = Read-ThumbnailDataUrl -ThumbnailRef $thumbRef
                    } catch {
                        $cachedCoverDataUrl = ""
                    }
                }

                $metaKey = "$coverKey|$isPlaying"
                $durationChanged = [Math]::Abs($duration - $lastEmittedDuration) -ge 1.0
                $posDrifted = $false
                if ($lastEmittedPos -ge 0) {
                    $projected = $lastEmittedPos
                    if ($isPlaying -and $metaKey -eq $lastEmittedMetaKey) {
                        $projected = $lastEmittedPos + ($nowUtc - $lastEmittedAtUtc).TotalSeconds
                    }
                    if ([Math]::Abs($position - $projected) -ge 2.5) {
                        $posDrifted = $true
                    }
                }

                if ((-not $hadActiveTrack) -or ($metaKey -ne $lastEmittedMetaKey) -or $durationChanged -or $posDrifted) {
                    $hadActiveTrack = $true
                    $lastEmittedMetaKey = $metaKey
                    $lastEmittedPos = $position
                    $lastEmittedDuration = $duration
                    $lastEmittedAtUtc = $nowUtc

                    $payload = [ordered]@{
                        title     = $title
                        artist    = $artist
                        album     = $album
                        app       = $appName
                        isPlaying = $isPlaying
                        position  = [Math]::Round($position, 2)
                        duration  = [Math]::Round($duration, 2)
                        cover     = $cachedCoverDataUrl
                        source    = "desktop-gsmtc"
                    }
                    $json = $payload | ConvertTo-Json -Compress -Depth 3
                    Emit-JsonLine $json
                }
            }
        }
    }

    Start-Sleep -Milliseconds 100
}
