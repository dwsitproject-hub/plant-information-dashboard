# The request loop for pilot tests T2-T5, T9 and the ALB checks (guideline Phase 8). Run it in PowerShell on an
# OFFICE LAPTOP whose hosts file maps pid-pilot.kpndomain.com to the ALB (172.28.92.68). Start it, then do the
# test step (stop a server, drop sessions...) while it runs; keep the output for the write-up.
#
#   .\loop.ps1                                  300 requests, 200 ms apart (about 60 s), through the ALB
#   .\loop.ps1 -Count 40 -DelayMs 0             the quick "40 x 200" check
#
# Prints how many requests got each status ("ERR" = no answer). A test passes only if the loop shows no failed
# request, unless the README table for that test says otherwise (T4: 502 while down; T5: a few for about 8 s).
param(
  [string]$Url = 'http://pid-pilot.kpndomain.com/api/v1/health',
  [int]$Count = 300,
  [int]$DelayMs = 200
)
1..$Count | ForEach-Object {
  try { (Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 5).StatusCode }
  catch {
    if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'ERR' }
  }
  if ($DelayMs -gt 0) { Start-Sleep -Milliseconds $DelayMs }
} | Group-Object | Select-Object Count, Name | Format-Table -AutoSize
