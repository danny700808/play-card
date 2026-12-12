# Run on the PC holding the originals. Reference data, when supplied, is local to the installation kit.
[CmdletBinding()]
param([string]$ReaderAccount)
$ErrorActionPreference='Stop'
if ($env:COMPUTERNAME -ne 'YOUZI-2') { throw '請將這個設定包複製到 YOUZI-2 副機，再從副機開啟。' }
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '請以系統管理員身分執行副機設定。' }
$root=Join-Path $env:LOCALAPPDATA 'YouziShippingPrint'
$archive=Join-Path $root 'originals'
$refFile=Join-Path $PSScriptRoot 'reference.json'
if (Test-Path -LiteralPath $refFile) {
    $ref=Get-Content -Raw -Encoding UTF8 -LiteralPath $refFile | ConvertFrom-Json
    $headers=@{Origin='https://danny700808.github.io';'X-Youzi-Print'='1'}
    $payload=@{channel='蝦皮';mode='reprint';orderNo=$ref.orderNo;tracking=$ref.tracking}
    function Invoke-Reader($path,$data) {
        $body=[Text.Encoding]::UTF8.GetBytes(($data | ConvertTo-Json -Compress))
        Invoke-RestMethod -Uri ("http://127.0.0.1:18182/"+$path) -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 55
    }
    $doc=Invoke-Reader 'cached-document' $payload
    if($doc.source -ne 'saved_original' -or $doc.tracking -ne $ref.tracking -or !$doc.pdfBase64){throw '未取得指定物流號碼的原始 PDF。'}
    $payload.pdfBase64=$doc.pdfBase64
    $verified=Invoke-Reader 'preview' $payload
    if($verified.tracking -ne $ref.tracking -or $verified.barcodeCount -lt 1){throw '原單條碼未通過核對。'}
    $saved=@(Get-ChildItem -LiteralPath $archive -Directory | ForEach-Object {
        $meta=Join-Path $_.FullName 'metadata.json'
        if(Test-Path -LiteralPath $meta){
            $item=Get-Content -Raw -Encoding UTF8 -LiteralPath $meta | ConvertFrom-Json
            if($item.orderNo -ceq $ref.orderNo -and $item.tracking -ceq $ref.tracking -and (Test-Path -LiteralPath (Join-Path $_.FullName 'source.pdf'))){ $_.Name }
        }
    })
    if(!$saved.Count){throw '列印助手已回覆，但未在原單保存資料夾找到這張單。'}
    Write-Host '原單與條碼已核對。'
}
if (!(Test-Path -LiteralPath $archive -PathType Container)){throw '副機的原單保存資料夾尚未建立。'}
if (!$ReaderAccount) {
    $hostInfo=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'host.json') | ConvertFrom-Json
    $clients=@($hostInfo.name)+@($hostInfo.addresses)
    $users=@(Get-SmbSession | Where-Object {$clients -contains ($_.ClientComputerName -replace '^\\\\','' -replace '^\[|\]$','')} | Select-Object -ExpandProperty ClientUserName -Unique)
    if ($users.Count -eq 1) { $ReaderAccount=$users[0] }
    else { $ReaderAccount=Read-Host '請輸入主機連線到副機時使用的 Windows 帳戶（例如 YOUZI-2\使用者名稱）' }
}
if($ReaderAccount -notmatch '^[^\\]+\\[^\\]+$'){throw '需要指定單一 Windows 使用者。'}
$sid=([Security.Principal.NTAccount]$ReaderAccount).Translate([Security.Principal.SecurityIdentifier])
if($sid.Value -notmatch '^S-1-5-21-' -or $sid.Value.EndsWith('-501')){throw '請使用具名的 Windows 使用者，不能使用來賓或共用群組。'}
# A named local/domain user, not a broad group. Refuse ambiguous directory objects.
$userType=Get-CimInstance Win32_UserAccount -Filter ("SID='"+$sid.Value+"'")
if(!$userType -or $userType.Disabled){throw '無法確認這個具名帳戶，請核對主機的 Windows 連線帳戶。'}
$name='YouziShopeeOriginals$'
$existing=Get-SmbShare -Name $name -ErrorAction SilentlyContinue
if($existing){
    $rules=@(Get-SmbShareAccess -Name $name)
    if($existing.Path -ne $archive -or !$existing.EncryptData -or $rules.Count -ne 1 -or $rules[0].AccessRight -ne 'Read' -or $rules[0].AccessControlType -ne 'Allow' -or ([Security.Principal.NTAccount]$rules[0].AccountName).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw '同名共用已存在，但設定不同。請保留原設定並核對。'}
}
$acl=Get-Acl -LiteralPath $archive
$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $archive -AclObject $acl
if(!$existing){New-SmbShare -Name $name -Path $archive -ReadAccess $ReaderAccount -EncryptData $true -CachingMode None -FolderEnumerationMode AccessBased | Out-Null}
Write-Host '副機原單唯讀共用已完成。請從主機核對連線；這次未送印。'
