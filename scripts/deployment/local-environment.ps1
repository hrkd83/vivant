#Requires -Version 7.4
# Only the checkout's private paths may contain deployment inputs.
function Get-VivantEnvironmentDirectory([string]$Name, [switch]$Initialize) {
    if ($Name -cnotmatch '^[a-z][a-z0-9]{0,3}\z' -or $Name -in 'aux', 'con', 'prn', 'nul' -or $Name -match '^(com|lpt)[1-9]$') {
        throw 'Use a valid environmentName or select an azd environment.'
    }
    $repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
    $root = Join-Path $repo '.local'
    $environment = Join-Path $root $Name
    $directories = @($root, $environment)
    if ($Initialize) {
        foreach ($folder in 'secrets', 'state', 'generated', 'evidence') {
            $directories += Join-Path $environment $folder
        }
    }
    foreach ($directory in $directories) {
        $entry = [IO.DirectoryInfo]::new($directory)
        if ($entry.LinkTarget -or ($entry.Exists -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw 'Use real directories under .local, without symbolic links or junctions.'
        }
        if (!$entry.Exists) {
            if (!$Initialize) { throw 'Run prepare-local-environment.ps1 first.' }
            if ($IsWindows) {
                $acl = [Security.AccessControl.DirectorySecurity]::new()
                $acl.SetAccessRuleProtection($true, $false)
                $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                    [Security.Principal.WindowsIdentity]::GetCurrent().User,
                    'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
                [IO.FileSystemAclExtensions]::Create($entry, $acl)
            } else {
                [void][IO.Directory]::CreateDirectory($directory, [IO.UnixFileMode]448)
            }
        }
    }
    $paramsFile = [IO.FileInfo]::new((Join-Path $environment 'params.local.json'))
    if ($paramsFile.LinkTarget -or ($paramsFile.Exists -and ($paramsFile.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'params.local.json must be a regular file.'
    }
    return $environment
}
