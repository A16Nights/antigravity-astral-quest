import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function psQuote(s) {
  return `'${String(s || "").replace(/'/g, "''")}'`;
}

function buildOcrScript({ imagePath = "", outTmpPath = "", processNames = [], titleKeyword = "" }) {
  const procList = (Array.isArray(processNames) ? processNames : [])
    .filter(Boolean)
    .map((p) => psQuote(p))
    .join(",");

  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]

function Await-WinRT($op, $resType) {
  $m = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod } |
    Select-Object -First 1
  $task = $m.MakeGenericMethod($resType).Invoke($null, @($op))
  $task.Wait()
  return $task.Result
}

$imgPath = ${psQuote(imagePath)}
$tmpPath = ${psQuote(outTmpPath)}
$src = 'file'

if ([string]::IsNullOrWhiteSpace($imgPath)) {
  $imgPath = $tmpPath
  $src = 'screen'
  $captured = $false

  $procNames = @(${procList})
  $titleKey = ${psQuote(titleKeyword)}
  if ($procNames.Count -gt 0 -or -not [string]::IsNullOrWhiteSpace($titleKey)) {
    try {
      Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SqWinCap {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@
      $targetHwnd = [IntPtr]::Zero
      foreach ($pn in $procNames) {
        $psList = Get-Process -Name $pn -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
        foreach ($p in $psList) {
          if (-not [SqWinCap]::IsIconic($p.MainWindowHandle)) { $targetHwnd = $p.MainWindowHandle; break }
        }
        if ($targetHwnd -ne [IntPtr]::Zero) { break }
      }
      if ($targetHwnd -eq [IntPtr]::Zero -and -not [string]::IsNullOrWhiteSpace($titleKey)) {
        $pByTitle = Get-Process -ErrorAction SilentlyContinue |
          Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$titleKey*" } |
          Select-Object -First 1
        if ($pByTitle -and -not [SqWinCap]::IsIconic($pByTitle.MainWindowHandle)) {
          $targetHwnd = $pByTitle.MainWindowHandle
        }
      }
      if ($targetHwnd -ne [IntPtr]::Zero) {
        $rc = New-Object SqWinCap+RECT
        if ([SqWinCap]::GetWindowRect($targetHwnd, [ref]$rc)) {
          $w = $rc.Right - $rc.Left
          $h = $rc.Bottom - $rc.Top
          if ($w -ge 320 -and $h -ge 200) {
            $bmpWin = New-Object System.Drawing.Bitmap($w, $h)
            $gWin = [System.Drawing.Graphics]::FromImage($bmpWin)
            $hdc = $gWin.GetHdc()
            $okPw = [SqWinCap]::PrintWindow($targetHwnd, $hdc, 2)
            $gWin.ReleaseHdc($hdc)
            $gWin.Dispose()
            if ($okPw) {
              # 抽样检查中心像素是否全黑（部分 DX12 独占窗口 PrintWindow 会出全黑，此时回退全屏）
              $nonBlack = $false
              foreach ($rx in @(0.35, 0.5, 0.65)) {
                foreach ($ry in @(0.4, 0.5, 0.6)) {
                  $px = $bmpWin.GetPixel([int]($w * $rx), [int]($h * $ry))
                  if (($px.R + $px.G + $px.B) -gt 24) { $nonBlack = $true; break }
                }
                if ($nonBlack) { break }
              }
              if ($nonBlack) {
                $bmpWin.Save($imgPath, [System.Drawing.Imaging.ImageFormat]::Png)
                $captured = $true
                $src = 'window'
              }
            }
            $bmpWin.Dispose()
          }
        }
      }
    } catch {}
  }

  if (-not $captured) {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bmp.Save($imgPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
  }
}

$file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
$stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$dec = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$sbmp = Await-WinRT ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) {
  $lang = New-Object Windows.Globalization.Language('zh-Hans-CN')
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
}
$res = Await-WinRT ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
$stream.Dispose()
$outObj = @{ ok = $true; source = $src; text = [string]$res.Text }
Write-Output ($outObj | ConvertTo-Json -Compress)
`.trim();
}

async function runOcrPs(psScript, timeoutMs = 12000) {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
  );
  const raw = String(stdout || "").trim().split(/\r?\n/).pop() || "";
  const parsed = JSON.parse(raw);
  const rawText = String(parsed.text || "");
  return {
    ok: Boolean(parsed.ok),
    source: parsed.source || "screen",
    rawText,
    compactText: rawText.replace(/\s+/g, "")
  };
}

export async function recognizeImageFile(imagePath, { timeoutMs = 12000 } = {}) {
  try {
    if (!imagePath || !fs.existsSync(imagePath)) {
      return { ok: false, rawText: "", compactText: "", source: "file", error: "图片文件不存在" };
    }
    const ps = buildOcrScript({ imagePath: path.resolve(imagePath) });
    return await runOcrPs(ps, timeoutMs);
  } catch (err) {
    return { ok: false, rawText: "", compactText: "", source: "file", error: err?.message || String(err) };
  }
}

export async function captureAndRecognizeScreen({
  processNames = [],
  titleKeyword = "",
  timeoutMs = 12000
} = {}) {
  const tmpPng = path.join(os.tmpdir(), `sq-ocr-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.png`);
  try {
    const ps = buildOcrScript({ outTmpPath: tmpPng, processNames, titleKeyword });
    return await runOcrPs(ps, timeoutMs);
  } catch (err) {
    return { ok: false, rawText: "", compactText: "", source: "screen", error: err?.message || String(err) };
  } finally {
    try { if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng); } catch {}
  }
}
