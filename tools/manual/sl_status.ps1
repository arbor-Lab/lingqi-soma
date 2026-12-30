#requires -Version 5.1
<#
  Diagnostic for the SnowLuma WebUI (127.0.0.1:5099): login with the stored
  credentials, print status / processes / QQ list / connections, refresh the
  cached token. Read-only towards QQ: it never logs an account in or out.
  The password comes from webui_password.txt in the data dir (tools\snowluma_auth.ps1),
  never from this file.
#>
param([int]$Port = 5099)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\tools\snowluma_auth.ps1')
$base = "http://127.0.0.1:$Port"
$h = Get-SnowLumaHeaders -Port $Port
$tok = [string]$h['x-snowluma-token']
Write-Host ("token=" + $tok.Substring(0, [Math]::Min(16, $tok.Length)) + "...")

function J([string]$path) { (Invoke-WebRequest -Uri "$base$path" -Headers $h -TimeoutSec 20).Content }
Write-Host '---- /api/status ----';      J '/api/status'
Write-Host '---- /api/processes ----';   J '/api/processes'
Write-Host '---- /api/qq-list ----';     J '/api/qq-list'
Write-Host '---- /api/connections ----'; J '/api/connections'
