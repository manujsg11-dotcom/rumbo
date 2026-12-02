#requires -Version 7.4
param(
  [Parameter(Mandatory)]
  [System.Net.IPAddress] $Address
)

$ErrorActionPreference = 'Stop'
$ip = $Address.IPAddressToString
$localAddresses = foreach ($adapter in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
  $adapter.GetIPProperties().UnicastAddresses.Address.IPAddressToString
}
if ($ip -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -or
    $ip -notin $localAddresses) {
  throw 'Indica la dirección IPv4 privada del PC en la misma red Wi-Fi que el iPhone.'
}

$started = [DateTimeOffset]::UtcNow
$rootKey = [Security.Cryptography.RSA]::Create(2048)
$serverKey = [Security.Cryptography.RSA]::Create(2048)
$hash = [Security.Cryptography.HashAlgorithmName]::SHA256
$padding = [Security.Cryptography.RSASignaturePadding]::Pkcs1
$rootRequest = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
  'CN=Rumbo vista previa temporal', $rootKey, $hash, $padding)
$rootRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true, $true, 0, $true))
$rootRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new('KeyCertSign', $true))
$root = $rootRequest.CreateSelfSigned($started.AddMinutes(-5), $started.AddHours(24))

$serverRequest = [Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=$ip", $serverKey, $hash, $padding)
$names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$names.AddIpAddress($Address)
$serverRequest.CertificateExtensions.Add($names.Build())
$usages = [Security.Cryptography.OidCollection]::new()
[void] $usages.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
$serverRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usages, $true))
$serverCert = $serverRequest.Create($root, $started.AddMinutes(-5), $started.AddHours(23),
  [Security.Cryptography.RandomNumberGenerator]::GetBytes(16))
$output = Join-Path (Split-Path $PSScriptRoot) 'node_modules/.rumbo-preview'
New-Item -ItemType Directory -Force $output | Out-Null
$rootPath = Join-Path $output 'rumbo-iphone.cer'
[IO.File]::WriteAllBytes($rootPath, $root.RawData)
Write-Host "Certificado público para el iPhone $rootPath"
Write-Host "Huella SHA-256 $($root.GetCertHashString($hash))"

$configuration = @{
  host = $ip
  tls = @{cert = $serverCert.ExportCertificatePem(); key = $serverKey.ExportPkcs8PrivateKeyPem()}
}
Push-Location (Split-Path $PSScriptRoot)
try {
  $configuration | ConvertTo-Json -Compress | node -e @'
const fs = require('node:fs');
const preview = require('./scripts/preview.cjs');
preview(8765, JSON.parse(fs.readFileSync(0, 'utf8')))
  .then(({server, origin}) => {
    console.log('Vista previa HTTPS (30 minutos): ' + origin + '/rumbo/');
    setTimeout(() => server.closeAllConnections(), 30 * 60 * 1000).unref();
    setTimeout(() => server.close(), 30 * 60 * 1000).unref();
  })
  .catch(error => {console.error(error.message);process.exitCode = 1;});
'@
  if ($LASTEXITCODE -ne 0) {throw 'No se pudo iniciar la vista previa HTTPS.'}
} finally {
  Pop-Location
  $root.Dispose()
  $rootKey.Dispose()
  $serverKey.Dispose()
  $serverCert.Dispose()
}
