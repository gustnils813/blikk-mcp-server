# Checks a Blikk API application directly: no Cloudflare, no ChatGPT or Claude.
# Read-only: it signs in, then asks each area for one page of up to 5 items and prints how many exist.
#
#   powershell -ExecutionPolicy Bypass -File scripts\test-blikk.ps1
#
# It asks for the application ID and the secret (typed hidden). Nothing is saved.
# -BaseUrl points it at another API, e.g. the mock: -BaseUrl http://127.0.0.1:8790 -AppId test -Secret secret
param(
  [string]$AppId,
  [string]$Secret,
  [string]$BaseUrl = 'https://publicapi.blikk.com'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if (-not $AppId) { $AppId = Read-Host 'Blikk application ID' }
if (-not $Secret) {
  $secure = Read-Host 'Blikk secret (hidden)' -AsSecureString
  $Secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}
$AppId = $AppId.Trim()
$Secret = $Secret.Trim()

# Status code and parsed JSON body of a failed request (Windows PowerShell 5.1 and PowerShell 7)
function Get-Failure($err) {
  $status = 0
  if ($err.Exception.Response) { $status = [int]$err.Exception.Response.StatusCode }
  $text = $null
  if ($err.ErrorDetails -and $err.ErrorDetails.Message) {
    $text = $err.ErrorDetails.Message
  } elseif ($err.Exception.Response -and $err.Exception.Response.GetResponseStream) {
    # Windows PowerShell 5.1 often leaves ErrorDetails empty: read the body from the response
    try {
      $stream = $err.Exception.Response.GetResponseStream()
      if ($stream.CanSeek) { $stream.Position = 0 }
      $text = (New-Object IO.StreamReader($stream)).ReadToEnd()
    } catch { }
  }
  $body = $null
  if ($text) {
    try { $body = $text | ConvertFrom-Json } catch { $body = [pscustomobject]@{ message = $text } }
  }
  [pscustomobject]@{ Status = $status; Body = $body; Text = $err.Exception.Message }
}

# 1. Sign in
$basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${AppId}:${Secret}"))
try {
  $token = Invoke-RestMethod -Method Post -Uri "$BaseUrl/v1/Auth/Token" -Headers @{ Authorization = "Basic $basic"; Accept = 'application/json' }
} catch {
  $f = Get-Failure $_
  if ($f.Status -eq 400 -or $f.Status -eq 401) {
    Write-Host "FAIL  Sign-in: Blikk rejected the application ID or secret ($($f.Status))." -ForegroundColor Red
    Write-Host "      Check for extra spaces, and that the ID and secret are not swapped."
  } elseif ($f.Status -eq 403) {
    Write-Host "FAIL  Sign-in: Blikk blocked this computer's IP address (403). Allow all IPs on the API application." -ForegroundColor Red
  } else {
    Write-Host "FAIL  Sign-in: $($f.Text)" -ForegroundColor Red
  }
  exit 1
}
Write-Host "OK    Signed in. Token valid until $($token.expires)" -ForegroundColor Green

# 2. One small read per area. Name -> path (first page, up to 5 items)
$checks = [ordered]@{
  'Users'             = '/v1/Admin/Users'
  'Projects'          = '/v1/Core/Projects'
  'Time reports'      = '/v1/Core/TimeReports'
  'Contacts'          = '/v1/Core/Contacts'
  'Invoices'          = '/v1/Core/Invoices'
  'Offers'            = '/v1/Core/Offers'
  'Opportunities'     = '/v1/Core/Opportunities'
  'Tasks'             = '/v1/Core/Tasks'
  'Material reports'  = '/v1/Core/MaterialReports'
  'Supplier invoices' = '/v1/Core/SupplierInvoices'
  'Articles'          = '/v1/Admin/Articles'
  'Project statuses'  = '/v1/Admin/ProjectStatuses'
  'Activities'        = '/v1/Admin/Activities'
}
$headers = @{ Authorization = "Bearer $($token.accessToken)"; Accept = 'application/json' }
$failed = 0

foreach ($name in $checks.Keys) {
  $uri = "$BaseUrl$($checks[$name])?page=1&pageSize=5"
  $label = $name.PadRight(18)
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    Start-Sleep -Milliseconds 300   # Blikk allows at most 4 requests a second
    try {
      $page = Invoke-RestMethod -Method Get -Uri $uri -Headers $headers
      $total = if ($null -ne $page.totalItemCount) { $page.totalItemCount } else { @($page.items).Count }
      Write-Host "OK    $label $total in total" -ForegroundColor Green
      break
    } catch {
      $f = Get-Failure $_
      if ($f.Status -eq 429 -and $attempt -lt 3) { Start-Sleep -Seconds 2; continue }
      $failed++
      if ($f.Status -eq 403 -and $f.Body -and $f.Body.ipAddressAllowed -eq $false) {
        Write-Host "FAIL  $label IP address not allowed (403). Allow all IPs on the API application." -ForegroundColor Red
      } elseif ($f.Status -eq 403) {
        $perm = if ($f.Body -and $f.Body.permissionsRequired) { ($f.Body.permissionsRequired -join ', ') } else { 'a read permission' }
        Write-Host "MISS  $label missing permission: $perm (403)" -ForegroundColor Yellow
      } else {
        $msg = if ($f.Body -and $f.Body.message) { $f.Body.message } else { $f.Text }
        Write-Host "FAIL  $label $($f.Status): $msg" -ForegroundColor Red
      }
      break
    }
  }
}

Write-Host ''
if ($failed -eq 0) { Write-Host 'All areas answered.' -ForegroundColor Green }
else { Write-Host "$failed area(s) did not answer. MISS lines need a permission ticked on the API application in Blikk." }
