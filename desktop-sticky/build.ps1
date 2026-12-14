$ErrorActionPreference = 'Stop'
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$fw = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
$outExe = Join-Path $PSScriptRoot "DaylogSticky.exe"
$src = Join-Path $PSScriptRoot "DaylogSticky.cs"

& $csc /nologo /target:winexe /optimize+ `
  /out:$outExe `
  /r:"$fw\System.Windows.Forms.dll" `
  /r:"$fw\System.Drawing.dll" `
  /r:"$fw\System.Net.Http.dll" `
  /r:"$fw\System.Web.Extensions.dll" `
  $src

if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Built: $outExe ($([Math]::Round((Get-Item $outExe).Length / 1KB, 1)) KB)"
