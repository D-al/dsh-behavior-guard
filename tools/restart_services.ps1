# restart_services.ps1 - precise service restart (2026-12-03)
# Root cause: Stop-Process -Name llama-server kills both 35B and embedding(8092).
# This script distinguishes by CommandLine port argument.
param(
  [switch]$All,
  [switch]$Dsh,
  [switch]$Embedding,
  [switch]$Recall
)

$ErrorActionPreference = 'SilentlyContinue'

function Stop-ByPort($port) {
  Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe'" |
    Where-Object { $_.CommandLine -match "--port\s+$port\b" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output "stopped llama port $port pid $($_.ProcessId)" }
}

function Start-Embedding {
  $env:CUDA_VISIBLE_DEVICES = ''
  $exe  = 'D:\llama.cpp\build\bin\llama-server.exe'
  $args = @('-m','E:\models\Qwen3-Embedding-0.6B-Q8_0.gguf','--host','127.0.0.1','--port','8092',
            '--embedding','--pooling','last','--embd-normalize','2','-c','8192','-b','4096','-ub','4096',
            '-np','1','-t','8','-ngl','0','--no-webui')
  Start-Process -FilePath $exe -ArgumentList $args -WindowStyle Hidden
  Write-Output 'embedding service started on 8092'
}

function Start-Recall {
  $py = 'D:\Python\python.exe'
  $script = 'D:\Brain\publish\dsh-behavior-guard\tools\context_recall_server.py'
  Start-Process -FilePath $py -ArgumentList @('-B', $script, '--port', '8093') -WindowStyle Hidden
  Write-Output 'recall service started on 8093'
}

function Restart-DshOnly {
  Stop-ScheduledTask -TaskName RestartDsh
  Get-Process -Name 'DeepSeek Harness' | Stop-Process -Force
  Start-Sleep -Seconds 4
  Start-ScheduledTask -TaskName RestartDsh
  Write-Output 'dsh restarted; embedding/recall untouched'
}

if ($All) {
  Restart-DshOnly
  Stop-ByPort 8092
  Start-Sleep -Seconds 2
  Start-Embedding
  Start-Recall
}
if ($Dsh)       { Restart-DshOnly }
if ($Embedding) { Stop-ByPort 8092; Start-Sleep -Seconds 2; Start-Embedding }
if ($Recall)    {
  Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" |
    Where-Object { $_.CommandLine -match 'context_recall_server.py' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Recall
}

Start-Sleep -Seconds 3
foreach ($p in @(8081,8092,8093)) {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$p/health" -UseBasicParsing -TimeoutSec 3
    Write-Output "port $p : $($r.StatusCode) OK"
  } catch { Write-Output "port $p : DOWN" }
}
