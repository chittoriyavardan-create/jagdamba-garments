$ErrorActionPreference = "Stop"
$env:JAVA_HOME = "C:\Users\hp\android-tools\jdk\jdk-21.0.5+11"
$env:ANDROID_HOME = "C:\Users\hp\android-tools\sdk"
$env:ANDROID_SDK_ROOT = "C:\Users\hp\android-tools\sdk"
$env:PATH = "$env:JAVA_HOME\bin;$env:ANDROID_SDK_ROOT\platform-tools;C:\Users\hp\android-tools\sdk\build-tools\37.0.0;$env:PATH"

$finalApk = "$PSScriptRoot\Jagdamba-Garments-v1.2.0.apk"

Push-Location $PSScriptRoot
try {
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "Vite build failed" }
  npx cap sync android
  if ($LASTEXITCODE -ne 0) { throw "Capacitor sync failed" }
  Push-Location "$PSScriptRoot\android"
  try {
    .\gradlew.bat assembleRelease --no-daemon
    if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease failed" }
  } finally {
    Pop-Location
  }
  $releaseApk = "$PSScriptRoot\android\app\build\outputs\apk\release\app-release.apk"
  if (-not (Test-Path $releaseApk)) { throw "Release APK not found at $releaseApk" }
  Copy-Item $releaseApk $finalApk -Force
  if (Test-Path "$PSScriptRoot\Jagdamba-Garments.apk") {
    Remove-Item "$PSScriptRoot\Jagdamba-Garments.apk" -Force
  }
  apksigner verify --verbose $finalApk
  if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed" }
  Write-Host "Final Release APK ready: $finalApk" -ForegroundColor Green
} finally {
  Pop-Location
}
