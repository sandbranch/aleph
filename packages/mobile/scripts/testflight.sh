#!/bin/bash
# Archives the iPhone app and uploads it to App Store Connect, where TestFlight
# hands it to testers (backlog #1762).
#
#   packages/mobile/scripts/testflight.sh            archive, sign and upload
#   packages/mobile/scripts/testflight.sh --export   archive and sign only: the
#                                                    .ipa is left in the output
#                                                    folder, nothing is uploaded
#
# The version and the build number come from the Xcode project's Version build
# phase: the root package.json's version, the same as the Mac's, and the
# commit count. App Store Connect refuses a build number it has had, so each
# upload needs a commit the last one didn't have.
#
# Signing is automatic, through the Apple account signed in to Xcode (Xcode ›
# Settings › Accounts). That account is the team's Account Holder, which may
# use Apple's cloud-managed distribution certificate. The notarization API key
# may not: that takes a key with the Admin role (tried 2026-12-22).
#
# The output folder is removed when the script ends, unless it fails or
# --export asked for the .ipa: then its path is printed.

set -euo pipefail

mode=upload
case "${1:-}" in
  '') ;;
  --export) mode=export ;;
  *) echo "usage: $0 [--export]" >&2; exit 2 ;;
esac

mobile="$(cd "$(dirname "$0")/.." && pwd)"
team=4TF2JKYGG9

# Xcode reads the account from the login keychain, which it can't do while the
# screen is locked: the export then fails with "Failed to Use Accounts" after
# the archive has taken minutes (seen 2026-12-23). So the script stops first.
if ioreg -n Root -d1 -a 2>/dev/null | grep -A1 IOConsoleLocked | grep -q '<true/>'; then
  echo "The Mac's screen is locked, so Xcode can't use the Apple account to sign. Unlock it and run this again." >&2
  exit 1
fi

out="$(mktemp -d "${TMPDIR:-/tmp}/aleph-testflight-XXXXXX")"
keep=0
finish() {
  if [ "$keep" = 1 ]; then echo "Output kept in $out"; else rm -rf "$out"; fi
}
trap 'keep=1' ERR
trap 'finish' EXIT

echo "Archiving Aleph for the App Store…"
xcodebuild -quiet \
  -project "$mobile/Aleph.xcodeproj" -scheme Aleph -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$out/Aleph.xcarchive" \
  -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" \
  archive

info="$out/Aleph.xcarchive/Products/Applications/Aleph.app/Info.plist"
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info")"
build="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$info")"

destination=upload
if [ "$mode" = export ]; then destination=export; keep=1; fi
cat > "$out/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$destination</string>
  <key>teamID</key><string>$team</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST

if [ "$mode" = export ]; then echo "Signing Aleph $version ($build)…"; else echo "Signing and uploading Aleph $version ($build)…"; fi
xcodebuild -quiet -exportArchive \
  -archivePath "$out/Aleph.xcarchive" \
  -exportOptionsPlist "$out/ExportOptions.plist" \
  -exportPath "$out/export" \
  -allowProvisioningUpdates

if [ "$mode" = export ]; then
  echo "Signed: $out/export/Aleph.ipa"
else
  echo "Uploaded Aleph $version ($build). App Store Connect processes it for about 10 to 30 minutes before TestFlight offers it."
fi
