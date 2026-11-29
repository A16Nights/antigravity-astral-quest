// 星辉委托板 · 零第三方依赖每日日报长图渲染器（Windows 原生 .NET System.Drawing GDI+）
// 活动较多时把纯文字日报渲染为深海星空卡片 PNG（支持多游戏自动双列瀑布流），避免在个人 QQ / QQ 群刷屏。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DATA_DIR, ensureDataDir } from "./store.mjs";

const execFileAsync = promisify(execFile);
const CACHE_DIR = path.join(DATA_DIR, "cache");

function stripEmojiPrefix(s) {
  return String(s || "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function fmtGenTime(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${mo}-${da} ${hh}:${mi}`;
}

/**
 * 将纯文本日报（本地生成或 AI 总结文本）解析为结构化卡片区块，供 GDI+ 精准排版与配色。
 */
export function parseReportToCardModel(input = {}) {
  const channel = input.channel === "group" ? "group" : "personal";
  const rawTitle = stripEmojiPrefix(input.title || (channel === "group" ? "今日二游活动群日报" : "今日活动日报"));
  const customHeader = stripEmojiPrefix(input.customHeader || "");
  const rawText = String(input.text || input.fullMessage || "").trim();

  const sections = [];
  let curSec = null;
  const ensureSec = (title, isCritical = false) => {
    curSec = { title: stripEmojiPrefix(title), isCritical, items: [] };
    sections.push(curSec);
    return curSec;
  };

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("【") && line.endsWith("】")) {
      const inner = line.slice(1, -1).trim();
      const isCritHead = line.includes("🔴") || inner.includes("紧急截止") || inner.includes("1天内");
      ensureSec(inner, isCritHead);
      continue;
    }

    if (!curSec) {
      ensureSec(channel === "group" ? "活动速报" : "今日摘要", false);
    }

    let level = "normal";
    let body = line.replace(/^[·•\-\*]\s*/, "");
    if (body.includes("🔴") || body.includes("[1天内紧急]")) {
      level = "critical";
      body = body.replace(/🔴\s*/g, "").replace(/\[1天内紧急\]\s*/g, "");
    } else if (body.includes("⚠")) {
      level = "warn";
      body = body.replace(/⚠\s*/g, "");
    } else if (body.startsWith("即将开始：") || body.startsWith("即将开始:")) {
      level = "upcoming";
      body = body.replace(/^即将开始[：:]\s*/, "");
    } else if (body.startsWith("长期：") || body.startsWith("长期:")) {
      level = "longterm";
      body = body.replace(/^长期[：:]\s*/, "");
    }

    body = stripEmojiPrefix(body);
    if (!body) continue;
    curSec.items.push({ level, text: body });
  }

  if (!sections.length) {
    sections.push({
      title: "今日概览",
      isCritical: false,
      items: [{ level: "normal", text: "今天所选游戏的限时活动都已清完或暂无符合筛选条件的活动~" }]
    });
  }

  return {
    channel,
    badge: channel === "group" ? "QQ 群活动速报" : "个人每日日报",
    title: rawTitle || "今日活动日报",
    customHeader,
    criticalCount: Number(input.criticalCount) || 0,
    urgentCount: Number(input.urgentCount) || 0,
    gameCount: Number(input.gameCount) || sections.filter((s) => !s.isCritical).length,
    generatedText: fmtGenTime(input.generatedAt || Date.now()),
    sections
  };
}

const RENDER_PS_SCRIPT = `
param([string]$JsonPath, [string]$OutPath)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing

$raw = [System.IO.File]::ReadAllText($JsonPath, [System.Text.Encoding]::UTF8)
$data = $raw | ConvertFrom-Json

function New-Color([string]$hex, [int]$alpha = 255) {
  $h = $hex.TrimStart('#')
  $r = [Convert]::ToInt32($h.Substring(0,2), 16)
  $g = [Convert]::ToInt32($h.Substring(2,2), 16)
  $b = [Convert]::ToInt32($h.Substring(4,2), 16)
  return [System.Drawing.Color]::FromArgb($alpha, $r, $g, $b)
}

function New-RoundRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [Math]::Min($r * 2, [Math]::Min($w, $h))
  if ($d -le 1) {
    $path.AddRectangle((New-Object System.Drawing.RectangleF($x, $y, $w, $h)))
    return $path
  }
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Fill-RoundRect($g, $brush, [float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-RoundRectPath $x $y $w $h $r
  $g.FillPath($brush, $p)
  $p.Dispose()
}

function Draw-RoundRect($g, $pen, [float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-RoundRectPath $x $y $w $h $r
  $g.DrawPath($pen, $p)
  $p.Dispose()
}

$critSecs = @($data.sections | Where-Object { $_.isCritical })
$gameSecs = @($data.sections | Where-Object { -not $_.isCritical })
$twoCol = $gameSecs.Count -ge 4

$W = if ($twoCol) { 1280 } else { 880 }
$padX = 32
$contentW = $W - ($padX * 2)
$colGap = 16
$colW = if ($twoCol) { [Math]::Floor(($contentW - $colGap) / 2) } else { $contentW }
$cardPadX = 18
$cardPadTop = 14
$cardPadBot = 14
$badgeColW = 58
$itemGap = 7
$secGap = 14

$fontFamily = "Microsoft YaHei UI"
try { $testF = New-Object System.Drawing.Font($fontFamily, 12); $testF.Dispose() } catch { $fontFamily = "Microsoft YaHei" }

$fBadge   = New-Object System.Drawing.Font($fontFamily, 9.5, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fTitle   = New-Object System.Drawing.Font($fontFamily, 19.5, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fSub     = New-Object System.Drawing.Font($fontFamily, 9.8, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fHeader  = New-Object System.Drawing.Font($fontFamily, 10.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fSecHead = New-Object System.Drawing.Font($fontFamily, 12, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fItem    = New-Object System.Drawing.Font($fontFamily, 10, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fTag     = New-Object System.Drawing.Font($fontFamily, 8.2, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fFoot    = New-Object System.Drawing.Font($fontFamily, 9, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)

# 注意：切勿开启 LineLimit，否则 GDI+ 在高度贴边时会吞掉整行不绘制
$sfWrap = New-Object System.Drawing.StringFormat
$sfWrap.Trimming = [System.Drawing.StringTrimming]::Character

$sfCenter = New-Object System.Drawing.StringFormat
$sfCenter.Alignment = [System.Drawing.StringAlignment]::Center
$sfCenter.LineAlignment = [System.Drawing.StringAlignment]::Center

$sfRight = New-Object System.Drawing.StringFormat
$sfRight.Alignment = [System.Drawing.StringAlignment]::Far

function Measure-Section($mg, $sec, [float]$boxW) {
  $headW = $boxW - ($cardPadX * 2) - 14
  $hSz = $mg.MeasureString([string]$sec.title, $fSecHead, [int]$headW, $sfWrap)
  $headH = [Math]::Max(24, [Math]::Ceiling($hSz.Height) + 2)
  $innerY = $cardPadTop + $headH + 10
  $txtW = $boxW - ($cardPadX * 2) - $badgeColW - 4
  $items = New-Object System.Collections.ArrayList
  foreach ($it in $sec.items) {
    $sz = $mg.MeasureString([string]$it.text, $fItem, [int]$txtW, $sfWrap)
    $ih = [Math]::Max(22, [Math]::Ceiling($sz.Height) + 3)
    [void]$items.Add([PSCustomObject]@{
      level = [string]$it.level
      text  = [string]$it.text
      relY  = $innerY
      h     = $ih
      txtW  = $txtW
    })
    $innerY += $ih + $itemGap
  }
  if ($items.Count -gt 0) { $innerY -= $itemGap }
  return [PSCustomObject]@{
    title      = [string]$sec.title
    isCritical = [bool]$sec.isCritical
    w          = $boxW
    h          = $innerY + $cardPadBot
    headH      = $headH
    items      = $items
    x          = 0
    y          = 0
  }
}

# Pass 1: measure layout
$mBmp = New-Object System.Drawing.Bitmap(16, 16)
$mg = [System.Drawing.Graphics]::FromImage($mBmp)
$mg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

$y = 26
$y += 30 # badge row
$titleSz = $mg.MeasureString([string]$data.title, $fTitle, [int]$contentW, $sfWrap)
$titleH = [Math]::Max(34, [Math]::Ceiling($titleSz.Height) + 4)
$y += $titleH + 8
$y += 34 # stat pills row

$headerH = 0
$headerY = $y
if ($data.customHeader -and ([string]$data.customHeader).Length -gt 0) {
  $hSz = $mg.MeasureString([string]$data.customHeader, $fHeader, [int]($contentW - 34), $sfWrap)
  $headerH = [Math]::Max(36, [Math]::Ceiling($hSz.Height) + 18)
  $y += $headerH + 14
}

$placedCards = New-Object System.Collections.ArrayList

# 顶部紧急区块始终全宽置顶（若紧急条数很多且双列开启，分成 2 列展示更紧凑）
foreach ($cs in $critSecs) {
  $m = Measure-Section $mg $cs $contentW
  $m.x = $padX
  $m.y = $y
  [void]$placedCards.Add($m)
  $y += $m.h + $secGap
}

if ($twoCol) {
  $colY = @($y, $y)
  foreach ($gs in $gameSecs) {
    $m = Measure-Section $mg $gs $colW
    $colIdx = if ($colY[0] -le $colY[1]) { 0 } else { 1 }
    $m.x = $padX + ($colIdx * ($colW + $colGap))
    $m.y = $colY[$colIdx]
    [void]$placedCards.Add($m)
    $colY[$colIdx] += $m.h + $secGap
  }
  $y = [Math]::Max($colY[0], $colY[1])
} else {
  foreach ($gs in $gameSecs) {
    $m = Measure-Section $mg $gs $contentW
    $m.x = $padX
    $m.y = $y
    [void]$placedCards.Add($m)
    $y += $m.h + $secGap
  }
}

$footerY = $y + 6
$totalH = [Math]::Max(260, [int]($footerY + 46))
$mg.Dispose()
$mBmp.Dispose()

# Pass 2: render high-clarity PNG
$bmp = New-Object System.Drawing.Bitmap($W, $totalH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

# Background gradient
$bgRect = New-Object System.Drawing.Rectangle(0, 0, $W, $totalH)
$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($bgRect, (New-Color "#0a1120"), (New-Color "#111e35"), 90)
$g.FillRectangle($bgBrush, $bgRect)
$bgBrush.Dispose()

# Top accent gradient bar
$barRect = New-Object System.Drawing.Rectangle(0, 0, $W, 5)
$barBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($barRect, (New-Color "#38bdf8"), (New-Color "#f5b95b"), 0)
$g.FillRectangle($barBrush, $barRect)
$barBrush.Dispose()

# Top badge pill
$curY = 26
$isGrp = ([string]$data.channel) -eq "group"
$pillBg = if ($isGrp) { New-Color "#a855f7" 54 } else { New-Color "#38bdf8" 46 }
$pillBd = if ($isGrp) { New-Color "#c084fc" 155 } else { New-Color "#38bdf8" 155 }
$pillFg = if ($isGrp) { New-Color "#f3e8ff" } else { New-Color "#7dd3fc" }

$bText = [string]$data.badge
$bSz = $g.MeasureString($bText, $fBadge)
$bW = [Math]::Ceiling($bSz.Width) + 22
$bH = 24
$br = New-Object System.Drawing.SolidBrush($pillBg)
$pn = New-Object System.Drawing.Pen($pillBd, 1)
Fill-RoundRect $g $br $padX $curY $bW $bH 12
Draw-RoundRect $g $pn $padX $curY $bW $bH 12
$br.Dispose(); $pn.Dispose()

$tBr = New-Object System.Drawing.SolidBrush($pillFg)
$g.DrawString($bText, $fBadge, $tBr, (New-Object System.Drawing.RectangleF([float]$padX, [float]$curY, [float]$bW, [float]$bH)), $sfCenter)
$tBr.Dispose()

# Top right timestamp
$timeBr = New-Object System.Drawing.SolidBrush((New-Color "#94a3b8"))
$g.DrawString([string]$data.generatedText, $fSub, $timeBr, (New-Object System.Drawing.RectangleF([float]$padX, [float]($curY + 3), [float]$contentW, [float]24)), $sfRight)
$timeBr.Dispose()
$curY += 30

# Title
$titleBr = New-Object System.Drawing.SolidBrush((New-Color "#f8fafc"))
$g.DrawString([string]$data.title, $fTitle, $titleBr, (New-Object System.Drawing.RectangleF([float]$padX, [float]$curY, [float]$contentW, [float]($titleH + 8))), $sfWrap)
$titleBr.Dispose()
$curY += $titleH + 8

# Summary stat pills
$pillX = [float]$padX
function Draw-StatPill([string]$label, [string]$bgHex, [int]$bgA, [string]$fgHex) {
  $sz = $g.MeasureString($label, $fSub)
  $pw = [float]([Math]::Ceiling($sz.Width) + 20)
  $ph = [float]24
  $b = New-Object System.Drawing.SolidBrush((New-Color $bgHex $bgA))
  $p = New-Object System.Drawing.Pen((New-Color $fgHex 110), 1)
  Fill-RoundRect $g $b $script:pillX $curY $pw $ph 12
  Draw-RoundRect $g $p $script:pillX $curY $pw $ph 12
  $b.Dispose(); $p.Dispose()
  $tb = New-Object System.Drawing.SolidBrush((New-Color $fgHex))
  $g.DrawString($label, $fSub, $tb, (New-Object System.Drawing.RectangleF($script:pillX, [float]$curY, $pw, $ph)), $sfCenter)
  $tb.Dispose()
  $script:pillX += $pw + 8
}

if ([int]$data.criticalCount -gt 0) {
  Draw-StatPill ("1天内紧急 " + [int]$data.criticalCount + " 项") "#ef4444" 52 "#fecaca"
}
if ([int]$data.urgentCount -gt 0) {
  Draw-StatPill ("快结束 " + [int]$data.urgentCount + " 项") "#f59e0b" 46 "#fde68a"
}
Draw-StatPill ("覆盖 " + [int]$data.gameCount + " 款游戏") "#38bdf8" 38 "#bae6fd"

# Custom header quote box
if ($headerH -gt 0) {
  $hb = New-Object System.Drawing.SolidBrush((New-Color "#1e293b" 220))
  $hp = New-Object System.Drawing.Pen((New-Color "#f5b95b" 120), 1)
  Fill-RoundRect $g $hb $padX $headerY $contentW $headerH 10
  Draw-RoundRect $g $hp $padX $headerY $contentW $headerH 10
  $hb.Dispose(); $hp.Dispose()
  $accentB = New-Object System.Drawing.SolidBrush((New-Color "#f5b95b"))
  Fill-RoundRect $g $accentB ($padX + 2) ($headerY + 6) 4 ($headerH - 12) 2
  $accentB.Dispose()
  $htb = New-Object System.Drawing.SolidBrush((New-Color "#fef3c7"))
  $g.DrawString([string]$data.customHeader, $fHeader, $htb, (New-Object System.Drawing.RectangleF([float]($padX + 18), [float]($headerY + 9), [float]($contentW - 30), [float]($headerH - 8))), $sfWrap)
  $htb.Dispose()
}

# Render all cards
foreach ($sec in $placedCards) {
  $sx = [float]$sec.x
  $sy = [float]$sec.y
  $sw = [float]$sec.w
  $sh = [float]$sec.h
  $isCrit = [bool]$sec.isCritical

  $cardBgHex = if ($isCrit) { "#2a131c" } else { "#142038" }
  $cardBdHex = if ($isCrit) { "#f87171" } else { "#38bdf8" }
  $cardBdAlpha = if ($isCrit) { 135 } else { 64 }
  $accentHex = if ($isCrit) { "#ef4444" } else { "#38bdf8" }
  $headHex = if ($isCrit) { "#fecaca" } else { "#e0f2fe" }

  $cb = New-Object System.Drawing.SolidBrush((New-Color $cardBgHex 238))
  $cp = New-Object System.Drawing.Pen((New-Color $cardBdHex $cardBdAlpha), 1.2)
  Fill-RoundRect $g $cb $sx $sy $sw $sh 12
  Draw-RoundRect $g $cp $sx $sy $sw $sh 12
  $cb.Dispose(); $cp.Dispose()

  # Left accent bar
  $ab = New-Object System.Drawing.SolidBrush((New-Color $accentHex))
  Fill-RoundRect $g $ab ($sx + $cardPadX) ($sy + $cardPadTop + 3) 4 ([Math]::Max(16, $sec.headH - 6)) 2
  $ab.Dispose()

  # Section title
  $shb = New-Object System.Drawing.SolidBrush((New-Color $headHex))
  $g.DrawString([string]$sec.title, $fSecHead, $shb, (New-Object System.Drawing.RectangleF([float]($sx + $cardPadX + 12), [float]($sy + $cardPadTop), [float]($sw - ($cardPadX * 2) - 12), [float]($sec.headH + 6))), $sfWrap)
  $shb.Dispose()

  # Divider
  $divP = New-Object System.Drawing.Pen((New-Color "#ffffff" 22), 1)
  $divY = $sy + $cardPadTop + $sec.headH + 4
  $g.DrawLine($divP, ($sx + $cardPadX), $divY, ($sx + $sw - $cardPadX), $divY)
  $divP.Dispose()

  # Items
  foreach ($it in $sec.items) {
    $iy = $sy + [float]$it.relY
    $ix = $sx + $cardPadX
    $lv = [string]$it.level

    $tagTxt = ""
    $tagBg = ""
    $tagFg = ""
    $txtHex = "#e2e8f0"
    if ($lv -eq "critical") {
      $tagTxt = "紧急"; $tagBg = "#dc2626"; $tagFg = "#ffffff"; $txtHex = "#fecaca"
    } elseif ($lv -eq "warn") {
      $tagTxt = "快结束"; $tagBg = "#d97706"; $tagFg = "#fffbeb"; $txtHex = "#fde68a"
    } elseif ($lv -eq "upcoming") {
      $tagTxt = "即将"; $tagBg = "#0284c7"; $tagFg = "#f0f9ff"; $txtHex = "#bae6fd"
    } elseif ($lv -eq "longterm") {
      $tagTxt = "长期"; $tagBg = "#475569"; $tagFg = "#e2e8f0"; $txtHex = "#cbd5e1"
    }

    if ($tagTxt -ne "") {
      $tb = New-Object System.Drawing.SolidBrush((New-Color $tagBg 235))
      Fill-RoundRect $g $tb $ix ($iy + 1) 48 18 5
      $tb.Dispose()
      $tfb = New-Object System.Drawing.SolidBrush((New-Color $tagFg))
      $g.DrawString($tagTxt, $fTag, $tfb, (New-Object System.Drawing.RectangleF([float]$ix, [float]($iy + 1), [float]48, [float]18)), $sfCenter)
      $tfb.Dispose()
    } else {
      $dotB = New-Object System.Drawing.SolidBrush((New-Color "#38bdf8" 220))
      $g.FillEllipse($dotB, [float]($ix + 20), [float]($iy + 7), [float]6, [float]6)
      $dotB.Dispose()
    }

    $ib = New-Object System.Drawing.SolidBrush((New-Color $txtHex))
    $g.DrawString([string]$it.text, $fItem, $ib, (New-Object System.Drawing.RectangleF([float]($ix + $badgeColW), [float]$iy, [float]$it.txtW, [float]($it.h + 6))), $sfWrap)
    $ib.Dispose()
  }
}

# Footer
$fDiv = New-Object System.Drawing.Pen((New-Color "#ffffff" 24), 1)
$g.DrawLine($fDiv, [float]$padX, [float]$footerY, [float]($padX + $contentW), [float]$footerY)
$fDiv.Dispose()
$fBr = New-Object System.Drawing.SolidBrush((New-Color "#94a3b8"))
$g.DrawString("AstralQuest · 星辉委托板  |  本地零依赖生成", $fFoot, $fBr, [float]$padX, [float]($footerY + 12))
$g.DrawString([string]$data.generatedText, $fFoot, $fBr, (New-Object System.Drawing.RectangleF([float]$padX, [float]($footerY + 12), [float]$contentW, [float]22)), $sfRight)
$fBr.Dispose()

$outDir = Split-Path -Parent $OutPath
if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
$bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)

$result = @{ ok = $true; width = $W; height = $totalH; path = $OutPath }
Write-Output ($result | ConvertTo-Json -Compress)

$g.Dispose()
$bmp.Dispose()
$fBadge.Dispose(); $fTitle.Dispose(); $fSub.Dispose(); $fHeader.Dispose()
$fSecHead.Dispose(); $fItem.Dispose(); $fTag.Dispose(); $fFoot.Dispose()
$sfWrap.Dispose(); $sfCenter.Dispose(); $sfRight.Dispose()
`;

export async function renderReportCardPng(reportInput, { outFile = "" } = {}) {
  ensureDataDir();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cardModel = parseReportToCardModel(reportInput);
  const tag = `${cardModel.channel}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpJson = path.join(os.tmpdir(), `sq-report-${tag}.json`);
  const tmpPs1 = path.join(os.tmpdir(), `sq-report-${tag}.ps1`);
  const pngPath = outFile || path.join(CACHE_DIR, `report-card-${cardModel.channel}.png`);

  try {
    fs.writeFileSync(tmpJson, JSON.stringify(cardModel), "utf8");
    fs.writeFileSync(tmpPs1, "\uFEFF" + RENDER_PS_SCRIPT, "utf8");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmpPs1, "-JsonPath", tmpJson, "-OutPath", pngPath],
      { timeout: 25000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
    );
    const line = String(stdout || "").trim().split(/\r?\n/).filter(Boolean).pop() || "";
    const parsed = line ? JSON.parse(line) : {};
    if (!fs.existsSync(pngPath)) {
      return { ok: false, error: "日报图片生成失败：未找到输出 PNG" };
    }
    const buf = fs.readFileSync(pngPath);
    return {
      ok: true,
      filePath: pngPath,
      width: Number(parsed.width) || 920,
      height: Number(parsed.height) || 0,
      bytes: buf.length,
      base64: buf.toString("base64")
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    try { fs.unlinkSync(tmpJson); } catch {}
    try { fs.unlinkSync(tmpPs1); } catch {}
  }
}
