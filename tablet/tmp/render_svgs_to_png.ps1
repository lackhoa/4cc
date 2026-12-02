# Renders every .svg in a folder to a .png beside it with headless Edge, one file at a time
# (a loop that does not wait for each Edge writes only one file).
param([string]$folder)
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
foreach ($svg in Get-ChildItem -Path $folder -Filter *.svg) {
  $png = [System.IO.Path]::ChangeExtension($svg.FullName, ".png")
  $url = "file:///" + ($svg.FullName -replace "\\", "/")
  Start-Process -FilePath $edge -ArgumentList @("--headless", "--disable-gpu", "--screenshot=$png", "--window-size=1850,800", $url) -Wait -WindowStyle Hidden
}
