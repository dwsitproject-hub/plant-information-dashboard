# Registers a Windows task that reads the Excel report folders, queues new workbooks, and sends them to
# staging. It runs every N minutes all day: a workbook that is open in Excel or was just saved is skipped
# and picked up on a later run, and a file that has not changed since the last send is skipped.
#
#   .\install-excel-report-task.ps1            hourly from 06:00
#   .\install-excel-report-task.ps1 07:30 30   every 30 minutes from 07:30
#
# The folders are set in Frontend/excel-report-sources.json. SMTP and SSH settings are the same as the
# logsheet task (Frontend/.env, .env.staging-push). The task stores no password.
$ErrorActionPreference = 'Stop'
$frontend = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'sync-excel-and-push.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
$at = if ($args.Count -gt 0) { $args[0] } else { '06:00' }
$every = if ($args.Count -gt 1) { [int]$args[1] } else { 60 }

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$script`"" -WorkingDirectory $frontend
$trigger = New-ScheduledTaskTrigger -Once -At $at -RepetitionInterval (New-TimeSpan -Minutes $every) -RepetitionDuration (New-TimeSpan -Days 1)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd -MultipleInstances IgnoreNew
Register-ScheduledTask `
  -TaskName 'Plant Dashboard Excel report sync' `
  -Description 'Read the Excel report folders (Palembang, Jambi), queue new workbooks, send them to staging, and mail the result.' `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Force | Out-Null

Write-Output "Registered 'Plant Dashboard Excel report sync' from $at, every $every minutes"
Write-Output "Node: $node"
Write-Output "Script: $script"
