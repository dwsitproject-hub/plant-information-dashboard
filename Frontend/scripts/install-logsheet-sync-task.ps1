# Registers one daily Windows task that runs every logsheet pull, then sends new days to staging.
# Each form still writes its own sync report. The combined summary is Docs/exports/logsheet-sync/sync-report.txt.
# The send summary is Docs/exports/staging-outbox/push-report.txt.
# Logsheet credentials stay in Frontend/.env.sync. Staging SSH settings stay in Frontend/.env.staging-push.
# The task itself does not store the password.
$ErrorActionPreference = 'Stop'
$frontend = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'sync-and-push-staging.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
# Pass one or more times, e.g. .install-logsheet-sync-task.ps1 12:00 16:00
$times = if ($args.Count -gt 0) { $args } else { @('16:00') }

$replaced = @(
  'Plant Dashboard utility sync',
  'Plant Dashboard RFA-004A sync',
  'Plant Dashboard TNF-004 sync',
  'Plant Dashboard RFA-004B sync',
  'Plant Dashboard sounding sync',
  'Plant Dashboard refinery quality sync',
  'Plant Dashboard analytical sync'
)
foreach ($name in $replaced) {
  $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if (-not $existing) { continue }
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  Write-Output "Unregistered '$name'"
}

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$script`"" -WorkingDirectory $frontend
$triggers = foreach ($t in $times) { New-ScheduledTaskTrigger -Daily -At $t }
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -DontStopOnIdleEnd `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 8)
Register-ScheduledTask `
  -TaskName 'Plant Dashboard logsheet sync' `
  -Description 'Download every logsheet form through today, store it locally, then send the new days to staging.' `
  -Action $action `
  -Trigger $triggers `
  -Settings $settings `
  -Force | Out-Null

Write-Output "Registered 'Plant Dashboard logsheet sync' daily at $($times -join ', ')"
Write-Output "Node: $node"
Write-Output "Script: $script"
