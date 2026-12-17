# Build a minimal unsigned console exe for the codesign:test:* jobs in .gitlab-ci.yml.
# Run with Windows PowerShell 5.1: pwsh 7 Add-Type cannot emit executables.
# ASCII only on purpose: Windows PowerShell 5.1 misreads UTF-8 without BOM.
param([Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $Output
if ($dir) { New-Item -ItemType Directory -Force $dir | Out-Null }
Add-Type -OutputType ConsoleApplication -OutputAssembly $Output -TypeDefinition @'
public static class Program { public static void Main() { System.Console.WriteLine("TokenWorks codesign test"); } }
'@
