# 掠锋 Android APK 一键构建脚本
# 依赖: Node(npm)、JDK 17、Android build-tools(aapt2/d8/zipalign/apksigner)、android.jar、debug keystore
# 默认工具链路径可用参数或环境变量覆盖:
#   LUEFENG_JDK / LUEFENG_BUILD_TOOLS / LUEFENG_ANDROID_JAR / LUEFENG_KEYSTORE
# 用法:
#   pwsh -File android-shell/build.ps1
#   pwsh -File android-shell/build.ps1 -BuildWeb
#   pwsh -File android-shell/build.ps1 -VersionCode 10344 -OutFile apk/luefeng-v1.3.43-r2.apk
param(
    [string]$VersionName = '',
    [int]$VersionCode = 0,
    [string]$OutFile = '',
    [string]$Keystore = '',
    [switch]$BuildWeb,
    [switch]$KeepWork
)

$ErrorActionPreference = 'Stop'

function Fail([string]$msg) {
    Write-Host "[APK] 失败: $msg" -ForegroundColor Red
    exit 1
}

function Step([string]$msg) {
    Write-Host "[APK] $msg" -ForegroundColor Cyan
}

$ShellDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ShellDir
# aapt2 在 Windows 上不支持含中文的目录路径，编译工作区固定放在 ASCII 临时目录
$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) 'luefeng-apk-build'

# ---------- 工具链定位 ----------
$Jdk = $null
foreach ($c in @($env:LUEFENG_JDK, $env:JAVA_HOME, 'F:\AI\apk\jdk-17.0.21.1+2')) {
    if ($c -and (Test-Path (Join-Path $c 'bin\javac.exe'))) { $Jdk = (Resolve-Path $c).Path; break }
}
if (-not $Jdk) { Fail '未找到 JDK 17，请设置 LUEFENG_JDK 或安装 JDK 17' }

$BuildTools = $null
foreach ($c in @($env:LUEFENG_BUILD_TOOLS, 'F:\AI\apk\android-14')) {
    if ($c -and (Test-Path (Join-Path $c 'aapt2.exe'))) { $BuildTools = (Resolve-Path $c).Path; break }
}
if (-not $BuildTools) { Fail '未找到 Android build-tools（需含 aapt2.exe/d8.bat/zipalign.exe/apksigner.bat），请设置 LUEFENG_BUILD_TOOLS' }

$PlatformJar = $null
foreach ($c in @($env:LUEFENG_ANDROID_JAR, 'F:\AI\apk\android-34\android.jar')) {
    if ($c -and (Test-Path $c)) { $PlatformJar = (Resolve-Path $c).Path; break }
}
if (-not $PlatformJar) { Fail '未找到 android.jar，请设置 LUEFENG_ANDROID_JAR' }

$KsPath = $Keystore
if (-not $KsPath) { $KsPath = $env:LUEFENG_KEYSTORE }
if (-not $KsPath) { $KsPath = Join-Path $env:USERPROFILE '.android\debug.keystore' }
if (-not (Test-Path $KsPath)) { Fail "未找到签名 keystore: $KsPath" }
$KsPath = (Resolve-Path $KsPath).Path
$KsAlias = if ($env:LUEFENG_KEY_ALIAS) { $env:LUEFENG_KEY_ALIAS } else { 'androiddebugkey' }
$KsPass = if ($env:LUEFENG_KS_PASS) { $env:LUEFENG_KS_PASS } else { 'android' }
$KeyPass = if ($env:LUEFENG_KEY_PASS) { $env:LUEFENG_KEY_PASS } else { 'android' }

$env:JAVA_HOME = $Jdk
$env:PATH = "$Jdk\bin;$BuildTools;$env:PATH"

# ---------- 构建 Web 资源 ----------
$Dist = Join-Path $RepoRoot 'dist'
$VersionJson = Join-Path $Dist 'version.json'
if ($BuildWeb -or -not (Test-Path (Join-Path $Dist 'index.html')) -or -not (Test-Path $VersionJson)) {
    Step '构建 Web 产物: npm run build'
    Push-Location $RepoRoot
    try {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "npm run build 失败 (exit $LASTEXITCODE)" }
    } finally {
        if ((Get-Location).Path -eq $RepoRoot) { Pop-Location }
    }
}
if (-not (Test-Path $VersionJson)) { Fail "缺少 $VersionJson，请先 npm run build" }
$verInfo = Get-Content $VersionJson -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $VersionName) { $VersionName = [string]$verInfo.version }
if (-not $VersionName) { Fail '无法从 dist/version.json 读取版本号' }

if ($VersionCode -le 0) {
    $parts = $VersionName.Split('.')
    if ($parts.Count -lt 3) { Fail "版本号格式不是 x.y.z: $VersionName" }
    $VersionCode = [int]$parts[0] * 10000 + [int]$parts[1] * 100 + [int]$parts[2]
}

$DateTag = Get-Date -Format 'yyyyMMdd'
if (-not $OutFile) {
    $OutFile = Join-Path $RepoRoot "apk\luefeng-v$VersionName-$DateTag.apk"
} elseif (-not [System.IO.Path]::IsPathRooted($OutFile)) {
    $OutFile = Join-Path $RepoRoot $OutFile
}
$OutDir = Split-Path -Parent $OutFile
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$OutFile = [System.IO.Path]::GetFullPath($OutFile)

Step "版本 v$VersionName (versionCode=$VersionCode), 输出: $OutFile"

# ---------- 准备临时目录 ----------
if (Test-Path $Tmp) { Remove-Item $Tmp -Recurse -Force }
foreach ($d in @('gen', 'classes', 'dex', 'assets\public')) {
    New-Item -ItemType Directory -Path (Join-Path $Tmp $d) -Force | Out-Null
}
Copy-Item (Join-Path $ShellDir 'AndroidManifest.xml') (Join-Path $Tmp 'AndroidManifest.xml') -Force
Copy-Item (Join-Path $ShellDir 'res') (Join-Path $Tmp 'res') -Recurse -Force
Copy-Item (Join-Path $ShellDir 'src') (Join-Path $Tmp 'src') -Recurse -Force

# ---------- 复制 dist 并注入 APK shim ----------
$AssetsPub = Join-Path $Tmp 'assets\public'
Copy-Item (Join-Path $Dist '*') $AssetsPub -Recurse -Force
$IndexPath = Join-Path $AssetsPub 'index.html'
$html = [System.IO.File]::ReadAllText($IndexPath, [System.Text.Encoding]::UTF8)
if ($html -notmatch '<head>') { Fail 'dist/index.html 缺少 <head>' }
if ($html -match 'AndroidApi\.request') { Fail 'dist/index.html 已包含 shim，疑似使用了已注入的产物作为 dist' }

$shim = @'
<script>
(function(){
  window.Capacitor = window.Capacitor || {};
  window.Capacitor.isNativePlatform = function(){ return true; };
  window.Capacitor.getPlatform = function(){ return 'android'; };
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function(input, init){
      try {
        var raw = (typeof input === 'string') ? input : (input && input.url) || '';
        var abs = new URL(raw, location.href);
        if (abs.origin === location.origin && abs.pathname.indexOf('/api/') === 0) {
          init = init || {};
          var method = String(init.method || (input && input.method) || 'GET').toUpperCase();
          var body = init.body;
          if (body != null && typeof body !== 'string') body = String(body);
          var headers = init.headers || {};
          var ct = headers['Content-Type'] || headers['content-type'] || 'application/json';
          var data = AndroidApi.request(method, abs.pathname + abs.search, body == null ? '' : body, ct);
          var parsed = JSON.parse(data);
          if (!parsed || parsed.status === 0) return Promise.reject(new Error('network_error'));
          var respBody = (parsed.status === 204 || parsed.status === 304) ? null : parsed.body;
          return Promise.resolve(new Response(respBody, { status: parsed.status, headers: { 'Content-Type': parsed.contentType || 'application/json; charset=utf-8' } }));
        }
      } catch (e) {}
      return origFetch(input, init);
    };
  }
})();
</script>
'@
$htmlNew = $html.Replace('<head>', "<head>`n$shim")
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($IndexPath, $htmlNew, $utf8NoBom)
$assetCount = (Get-ChildItem $AssetsPub -Recurse -File | Measure-Object).Count
Step "已复制 dist 并注入 shim ($assetCount 个文件)"

# ---------- 编译资源 ----------
Step 'aapt2 compile / link'
$ResZip = Join-Path $Tmp 'res.zip'
$BaseApk = Join-Path $Tmp 'base.apk'
$GenDir = Join-Path $Tmp 'gen'
& "$BuildTools\aapt2.exe" compile --dir (Join-Path $Tmp 'res') -o $ResZip
if ($LASTEXITCODE -ne 0) { Fail "aapt2 compile 失败 (exit $LASTEXITCODE)" }
& "$BuildTools\aapt2.exe" link -o $BaseApk -I $PlatformJar --manifest (Join-Path $Tmp 'AndroidManifest.xml') -R $ResZip --java $GenDir --min-sdk-version 24 --target-sdk-version 34 --version-code $VersionCode --version-name $VersionName --auto-add-overlay
if ($LASTEXITCODE -ne 0) { Fail "aapt2 link 失败 (exit $LASTEXITCODE)" }

# ---------- 编译 Java ----------
Step 'javac'
$ClassDir = Join-Path $Tmp 'classes'
$sources = @()
$sources += (Get-ChildItem (Join-Path $Tmp 'src') -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$sources += (Get-ChildItem $GenDir -Recurse -Filter *.java | ForEach-Object { $_.FullName })
& "$Jdk\bin\javac.exe" -encoding UTF-8 -source 8 -target 8 -nowarn -bootclasspath $PlatformJar -classpath $PlatformJar -d $ClassDir @sources
if ($LASTEXITCODE -ne 0) { Fail "javac 失败 (exit $LASTEXITCODE)" }

# ---------- dex ----------
Step 'd8'
$DexDir = Join-Path $Tmp 'dex'
$classes = @(Get-ChildItem $ClassDir -Recurse -Filter *.class | ForEach-Object { $_.FullName })
$d8args = @('--release', '--lib', $PlatformJar, '--min-api', '24', '--output', $DexDir) + $classes
& "$BuildTools\d8.bat" @d8args
if ($LASTEXITCODE -ne 0) { Fail "d8 失败 (exit $LASTEXITCODE)" }
if (-not (Test-Path (Join-Path $DexDir 'classes.dex'))) { Fail 'd8 未生成 classes.dex' }

# ---------- 打包 assets 与 classes.dex（手动写入正斜杠路径，避免 Windows 反斜杠 entry 导致 AssetManager 读不到） ----------
Step '写入 assets 与 classes.dex'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($BaseApk, 'Update')
try {
    $assetsRoot = Join-Path $Tmp 'assets'
    foreach ($f in Get-ChildItem $assetsRoot -Recurse -File) {
        $rel = 'assets/' + $f.FullName.Substring($assetsRoot.Length + 1).Replace('\', '/')
        $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
        $es = $entry.Open()
        $fs = [System.IO.File]::OpenRead($f.FullName)
        try { $fs.CopyTo($es) } finally { $fs.Close(); $es.Close() }
    }
    $entry = $zip.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
    $es = $entry.Open()
    $fs = [System.IO.File]::OpenRead((Join-Path $DexDir 'classes.dex'))
    try { $fs.CopyTo($es) } finally { $fs.Close(); $es.Close() }
} finally {
    $zip.Dispose()
}

# ---------- 对齐 / 签名 / 校验 ----------
Step 'zipalign / apksigner'
$Aligned = Join-Path $Tmp 'aligned.apk'
& "$BuildTools\zipalign.exe" -p -f 4 $BaseApk $Aligned
if ($LASTEXITCODE -ne 0) { Fail "zipalign 失败 (exit $LASTEXITCODE)" }

if (Test-Path $OutFile) { Remove-Item $OutFile -Force }
& "$BuildTools\apksigner.bat" sign --v4-signing-enabled false --ks $KsPath --ks-pass "pass:$KsPass" --key-pass "pass:$KeyPass" --ks-key-alias $KsAlias --out $OutFile $Aligned
if ($LASTEXITCODE -ne 0) { Fail "apksigner sign 失败 (exit $LASTEXITCODE)" }

& "$BuildTools\zipalign.exe" -c -p 4 $OutFile
if ($LASTEXITCODE -ne 0) { Fail 'zipalign 校验失败' }

$verifyOut = & "$BuildTools\apksigner.bat" verify --verbose $OutFile 2>&1
if ($LASTEXITCODE -ne 0) { $verifyOut | ForEach-Object { Write-Host $_ }; Fail 'apksigner verify 失败' }
$verified = ($verifyOut | Select-String 'Verifies' | Measure-Object).Count -gt 0
if (-not $verified) { $verifyOut | ForEach-Object { Write-Host $_ }; Fail 'APK 签名校验未通过' }

$badging = & "$BuildTools\aapt2.exe" dump badging $OutFile 2>&1
$pkgLine = ($badging | Select-Object -First 1)
if ($pkgLine -notmatch "versionCode='$VersionCode'" -or $pkgLine -notmatch "versionName='$([regex]::Escape($VersionName))'") {
    Fail "APK badging 版本信息不匹配: $pkgLine"
}

# 结构自检: 无反斜杠 entry，关键文件存在
$z = [System.IO.Compression.ZipFile]::OpenRead($OutFile)
try {
    $bad = @($z.Entries | Where-Object { $_.FullName.Contains('\') })
    if ($bad.Count -gt 0) { Fail "APK 内存在反斜杠路径 entry: $($bad[0].FullName)" }
    foreach ($need in @('classes.dex', 'assets/public/index.html', 'assets/public/version.json')) {
        if (-not ($z.Entries | Where-Object { $_.FullName -eq $need })) { Fail "APK 缺少 $need" }
    }
} finally {
    $z.Dispose()
}

$fi = Get-Item $OutFile
$hash = (Get-FileHash $OutFile -Algorithm SHA256).Hash
$shaFile = "$OutFile.sha256"
[System.IO.File]::WriteAllText($shaFile, "$hash  $($fi.Name)`n", $utf8NoBom)

Write-Host ""
Write-Host "[APK] 完成" -ForegroundColor Green
Write-Host "  file:    $($fi.FullName)"
Write-Host "  version: v$VersionName (versionCode=$VersionCode)"
Write-Host "  size:    $([math]::Round($fi.Length / 1MB, 2)) MB"
Write-Host "  sha256:  $hash"
Write-Host "  sha文件: $shaFile"

if (-not $KeepWork) {
    Remove-Item $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}